import { runtimeResource } from '../../common/runtime/installationPaths';
import { Inject, Injectable } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isIPv4 } from 'node:net';
import { ProcessRunner } from '../../common/runtime/process';
import { ConfigurationPort, routingProcess, routingConfiguration } from './ports';
import { ProxyReloadService } from './proxyReload.service';
export {
  routingProcess as ROUTING_PROCESS,
  routingConfiguration as ROUTING_CONFIGURATION,
} from './ports';
import * as wizard from './wizardAliases';
import * as application from './applicationAliases';
import { impact } from './impact';
import { Settings } from './types';
export interface RoutingCommand {
  environment?: NodeJS.ProcessEnv;
  action:
    'start' | 'stop' | 'reload' | 'recovery' | 'proxies' | 'stop-proxies' | 'apply' | 'impact';
  root: string;
  templates?: string;
  projects?: string[];
  archive?: string;
  current?: string;
}
const prefixes = ['PROD', 'BETA', 'REVIEW'];
const keys = [
  'PROJECT_NAME',
  'PROJECT_TEMPLATE',
  'NGINX_PROXY_IMAGE',
  'BOOTSTRAPPER_IP',
  'GITLAB_IP',
  'WIZARD_IP',
  'SYNC_ENABLE',
  'WIZARD_ENABLE',
  ...['GITLAB', 'GITLAB_REGISTRY', 'SYNC', 'WIZARD', ...prefixes].flatMap((prefix) =>
    ['HOST', 'DOMAIN_MODE', 'SSL', 'SSL_KEY', 'PROXY'].map((key) => prefix + '_' + key),
  ),
  ...prefixes.map((prefix) => 'USE_' + prefix + '_HOST'),
];
const defaults = Object.fromEntries(keys.map((key) => [key, '']));
@Injectable()
export class ProjectsRoutingService {
  constructor(
    @Inject(routingProcess) private readonly process: ProcessRunner,
    @Inject(routingConfiguration) private readonly configuration: ConfigurationPort,
    private readonly proxyReload: ProxyReloadService,
  ) {}

  run(command: RoutingCommand): unknown {
    if (!path.isAbsolute(command.root)) {
      throw Error('Absolute routing checkout required.');
    }

    if (command.action === 'impact') {
      if (!command.archive || !command.current) {
        throw Error('Configuration archive and current state required.');
      }

      return impact(command.archive, command.current);
    }

    if (command.action === 'stop') {
      return this.stop(command);
    }

    if (command.action === 'stop-proxies') {
      return this.stopProxies(command);
    }

    if (command.action === 'proxies') {
      return this.proxies(command, false);
    }

    if (command.action === 'apply') {
      return this.transaction(
        runtimeResource(command.root, 'config/nginx-proxy/.projects'),
        '.env',
        () => {
          this.proxies(command, true);
          this.render({ ...command, action: 'reload' });
        },
      );
    }

    if (!['start', 'reload', 'recovery'].includes(command.action)) {
      throw Error('Unknown routing action.');
    }

    return this.render(command);
  }

  /** Rebuild disposable address records without creating or changing any containers. */
  reconstructProxyRuntime(root: string): void {
    if (!path.isAbsolute(root)) {
      throw Error('Absolute routing checkout required.');
    }

    const records = new Map<string, string>();
    for (const file of this.projectPaths(root)) {
      const project = this.configuration.read([file], keys, defaults),
        name = project.PROJECT_NAME;

      if (project.PROJECT_TEMPLATE === 'wizard' && name === 'wizard') {
        continue;
      }

      if (!/^[a-zA-Z0-9_-]+$/.test(name) || records.has(name)) {
        throw Error('Invalid project proxy identity.');
      }

      let content = '';
      for (const prefix of prefixes) {
        if (project['USE_' + prefix + '_HOST'] === 'true') {
          content += prefix + '_PROXY=' + this.runningProxyAddress(name, prefix) + '\n';
        }
      }
      records.set(name, content);
    }
    // Validate every enabled proxy before publishing any local cache records.
    for (const [name, content] of records) {
      this.writeProxyRecord(root, name, content);
    }
  }

  private runningProxyAddress(project: string, prefix: string): string {
    const service = prefix.toLowerCase(),
      name = project + '_' + service + '_1';
    const object = (value: unknown): Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const inspect = (identity: string, expectedId?: string) => {
      const container = object(
          JSON.parse(
            this.process.run(
              'docker',
              [
                '--host=unix:///var/run/docker.sock',
                'container',
                'inspect',
                '--format',
                '{{json .}}',
                identity,
              ],
              { timeout: 180000, maxBuffer: 65536 },
            ).stdout,
          ),
        ),
        state = object(container.State),
        labels = object(object(container.Config).Labels);

      if (
        typeof container.Id !== 'string' ||
        !/^[a-f0-9]{64}$/.test(container.Id) ||
        (expectedId !== undefined && container.Id !== expectedId) ||
        container.Name !== '/' + name ||
        state.Running !== true ||
        state.Paused === true ||
        state.Restarting === true ||
        labels['com.docker.compose.project'] !== project ||
        labels['com.docker.compose.service'] !== service
      ) {
        throw Error('project-proxy-runtime-identity-required');
      }

      return container;
    };
    const selected = inspect(name),
      container = inspect(String(selected.Id), String(selected.Id)),
      addresses = Object.values(object(object(container.NetworkSettings).Networks)).map(
        (network) => object(network).IPAddress,
      );

    if (
      addresses.length !== 1 ||
      typeof addresses[0] !== 'string' ||
      !isIPv4(addresses[0]) ||
      /^(?:0|127)\./.test(addresses[0]) ||
      Number(addresses[0].split('.')[0]) >= 224
    ) {
      throw Error('project-proxy-runtime-address-required');
    }

    return addresses[0];
  }

  private writeProxyRecord(root: string, name: string, content: string): void {
    const directory = runtimeResource(root, 'config/nginx-proxy/.projects');
    fs.mkdirSync(directory, { recursive: true });
    const temporary = fs.mkdtempSync(path.join(directory, '.routing-'));
    try {
      const next = path.join(temporary, 'record');
      fs.writeFileSync(next, content, { mode: 0o600 });
      fs.renameSync(next, path.join(directory, '.' + name + '.env'));
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }

  private stop(command: RoutingCommand): void {
    const root = command.root,
      main = runtimeResource(root, 'config/system/.docker.env'),
      gitlab = runtimeResource(root, 'config/gitlab/.docker.env');
    const files =
      fs.existsSync(main) && fs.existsSync(gitlab)
        ? [main, gitlab]
        : [runtimeResource(root, 'config/system/.seed.env'), path.join(root, '.docker.env')];
    const compose = runtimeResource(root, 'config/system/docker-compose.yml');
    const selected = [
      ...new Set(
        [...fs.readFileSync(compose, 'utf8').matchAll(/\$\{([A-Z_][A-Z0-9_]*)/g)].map(
          (match) => match[1],
        ),
      ),
    ];
    const environment = this.configuration.read(
      files,
      selected,
      Object.fromEntries(selected.map((key) => [key, process.env[key] || ''])),
    );
    this.process.run(
      'docker',
      [
        '--host=unix:///var/run/docker.sock',
        'compose',
        '--compatibility',
        '-f',
        'docker-compose.yml',
        'stop',
        'web',
      ],
      {
        cwd: runtimeResource(root, 'config/system'),
        env: { ...process.env, ...environment },
        timeout: 180000,
      },
    );
  }

  private stopProxies(command: RoutingCommand): void {
    for (const file of this.projectPaths(command.root)) {
      const project = this.configuration.read([file], keys, defaults),
        name = project.PROJECT_NAME;

      if (project.PROJECT_TEMPLATE === 'wizard' && name === 'wizard') {
        continue;
      }

      if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
        throw Error('Invalid project proxy identity.');
      }

      this.process.run(
        'docker',
        ['--host=unix:///var/run/docker.sock', 'compose', '--compatibility', '-p', name, 'down'],
        {
          cwd: runtimeResource(command.root, 'config/nginx-proxy'),
          timeout: 180000,
        },
      );
    }
  }

  private projectPaths(root: string): string[] {
    return ['.projects.env', 'projects.env'].flatMap((name) => {
      const directory = runtimeResource(root, 'config/system/' + name);
      return fs.existsSync(directory)
        ? fs
            .readdirSync(directory)
            .filter(
              (file) => file.endsWith('.env') && fs.statSync(path.join(directory, file)).isFile(),
            )
            .sort()
            .map((file) => path.join(directory, file))
        : [];
    });
  }

  private transaction<T>(directory: string, suffix: string, action: () => T): T {
    fs.mkdirSync(directory, { recursive: true });
    const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'system-routing-'));
    try {
      fs.cpSync(directory, snapshot, { recursive: true, verbatimSymlinks: true });
      try {
        return action();
      } catch (error) {
        for (const name of fs.readdirSync(directory)) {
          if (name.endsWith(suffix) && fs.lstatSync(path.join(directory, name)).isFile()) {
            fs.unlinkSync(path.join(directory, name));
          }
        }
        fs.cpSync(snapshot, directory, { recursive: true, verbatimSymlinks: true });
        throw error;
      }
    } finally {
      fs.rmSync(snapshot, { recursive: true, force: true });
    }
  }

  private proxies(command: RoutingCommand, targeted: boolean): void {
    const root = command.root,
      directory = runtimeResource(root, 'config/nginx-proxy/.projects');
    fs.mkdirSync(directory, { recursive: true });
    const mainFile = runtimeResource(root, 'config/system/.docker.env');
    const main = this.configuration.read(
      fs.existsSync(mainFile) ? [mainFile] : [],
      ['NGINX_PROXY_IMAGE', 'SYSTEM_LOG_MAX_SIZE', 'SYSTEM_LOG_MAX_FILES'],
      Object.fromEntries(
        ['NGINX_PROXY_IMAGE', 'SYSTEM_LOG_MAX_SIZE', 'SYSTEM_LOG_MAX_FILES'].map((key) => [
          key,
          process.env[key] || '',
        ]),
      ),
    );
    for (const file of this.projectPaths(root)) {
      const project = this.configuration.read([file], keys, defaults),
        name = project.PROJECT_NAME;

      if (
        (project.PROJECT_TEMPLATE === 'wizard' && name === 'wizard') ||
        (command.projects?.length && !command.projects.includes(name))
      ) {
        continue;
      }

      if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
        throw Error('Invalid project proxy identity.');
      }

      const options = {
        cwd: runtimeResource(root, 'config/nginx-proxy'),
        env: { ...process.env, ...main },
        timeout: 180000,
      };
      let content = '';
      for (const prefix of prefixes) {
        if (project['USE_' + prefix + '_HOST'] === 'true') {
          const environment = prefix.toLowerCase();
          const preserve =
            targeted ||
            !!command.projects?.length ||
            process.env.SYSTEM_PROJECT_ROUTING_ONLY === 'true';
          this.process.run(
            'docker',
            [
              '--host=unix:///var/run/docker.sock',
              'compose',
              '--compatibility',
              '-p',
              name,
              'up',
              preserve ? '--no-recreate' : '--remove-orphans',
              '--no-build',
              '-d',
              environment,
            ],
            options,
          );
          const address = this.process
            .run(
              'docker',
              [
                'inspect',
                '-f',
                '{{range.NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
                name + '_' + environment + '_1',
              ],
              options,
            )
            .stdout.trim();

          if (!/^[0-9a-fA-F:.]+$/.test(address)) {
            throw Error('Invalid project proxy address.');
          }

          content += prefix + '_PROXY=' + address + '\n';
        }
      }
      this.writeProxyRecord(root, name, content);
    }
  }

  private render(command: RoutingCommand): void {
    const environment = command.environment ?? process.env;
    const root = command.root,
      recovery = command.action === 'recovery',
      mainFile = runtimeResource(root, 'config/system/.docker.env'),
      projects = runtimeResource(root, 'config/system/.projects.env');
    // Every alias is checked before replacing templates or invoking Docker.
    const wizardAliases = recovery ? '' : wizard.render(wizard.validateFiles(mainFile, projects));
    const appAliases = recovery
      ? ''
      : application.render(
          application.validate(
            fs.readFileSync(mainFile, 'utf8'),
            wizard.projectFiles(projects).map((file) => file.content),
            true,
          ),
        );
    const composeFile = runtimeResource(root, 'config/system/docker-compose.yml');
    const composeKeys = fs.existsSync(composeFile)
      ? [...fs.readFileSync(composeFile, 'utf8').matchAll(/\$\{([A-Z_][A-Z0-9_]*)/g)].map(
          (match) => match[1],
        )
      : [];
    const mainKeys = [...new Set([...keys, ...composeKeys])];
    const main = this.configuration.read(
      [
        path.join(root, '.docker.env'),
        runtimeResource(root, 'config/gitlab/.docker.env'),
        mainFile,
      ],
      mainKeys,
      Object.fromEntries(mainKeys.map((key) => [key, environment[key] || ''])),
    );
    const render = (
      mode: string,
      upstream: string,
      address: string,
      port: string,
      host: string,
      certificate: string,
      key: string,
    ) => {
      const names = [
        'default.conf.template',
        'default.wildcard.conf.template',
        'default.ssl.conf.template',
        'default.wildcard.ssl.conf.template',
      ];

      if (!/^[0-3]$/.test(mode)) {
        return '';
      }

      const values: Settings = {
        PROXY_UPSTREAM: upstream,
        PROXY_IP: address,
        PROXY_PORT: port,
        PROXY_HOSTNAME: host,
        PROXY_SSL_CERT_PATH: certificate,
        PROXY_SSL_CERT_KEY_PATH: key,
      };
      return fs
        .readFileSync(path.join(root, 'templates/nginx', names[Number(mode)]), 'utf8')
        .replace(/\$\{(PROXY_[A-Z_]+)\}/g, (_, name: string) => values[name] ?? '');
    };
    const route = (
      settings: Settings,
      prefix: string,
      upstream: string,
      address: string,
      port = '80',
    ) =>
      render(
        settings[prefix + '_DOMAIN_MODE'],
        upstream,
        address,
        port,
        settings[prefix + '_HOST'],
        settings[prefix + '_SSL'],
        settings[prefix + '_SSL_KEY'],
      );
    let content = route(main, 'GITLAB', 'gitlab', main.GITLAB_IP);

    if (!recovery) {
      content += '\ninclude /etc/nginx/templates/wizard-environments/*.conf;\n';
    }

    content += route(main, 'GITLAB_REGISTRY', 'registry', main.GITLAB_IP, '5050');

    if (!recovery) {
      for (const file of this.projectPaths(root)) {
        const project = this.configuration.read([file], keys, defaults),
          name = project.PROJECT_NAME;

        if (project.PROJECT_TEMPLATE === 'wizard' && name === 'wizard') {
          continue;
        }

        if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
          throw Error('Invalid project routing identity.');
        }

        const selected = this.configuration.read(
          [file, runtimeResource(root, 'config/nginx-proxy/.projects/.' + name + '.env')],
          keys,
          defaults,
        );
        for (const prefix of prefixes) {
          if (selected['USE_' + prefix + '_HOST'] === 'true') {
            content += route(
              selected,
              prefix,
              name + '_' + prefix.toLowerCase(),
              selected[prefix + '_PROXY'],
            );
          }
        }
      }

      if (main.SYNC_ENABLE === 'true') {
        content += route(main, 'SYNC', 'sync', main.BOOTSTRAPPER_IP, '8071');
      }

      if (main.WIZARD_ENABLE === 'true') {
        const wizardSettings = this.configuration.read(
          [runtimeResource(root, 'wizard/.docker.env')],
          ['WIZARD_IP'],
          defaults,
        );
        content += route(main, 'WIZARD', 'wizard', wizardSettings.WIZARD_IP);
      }
    }

    const directory = command.templates || '/templates';
    this.transaction(directory, '.template', () => {
      fs.copyFileSync(
        path.join(root, 'templates/nginx/acme-http01.conf.template'),
        path.join(directory, '00-acme-http01.conf.template'),
      );
      fs.writeFileSync(
        path.join(directory, 'zz-wizard-aliases.conf.template'),
        wizardAliases.replace(/\n*$/, '') + '\n',
      );
      fs.writeFileSync(
        path.join(directory, 'zz-application-aliases.conf.template'),
        appAliases.replace(/\n*$/, '') + '\n',
      );
      fs.writeFileSync(path.join(directory, 'default.conf.template'), content);

      if (command.action === 'reload') {
        this.proxyReload.reload();
      } else {
        this.process.run(
          'docker',
          [
            '--host=unix:///var/run/docker.sock',
            'compose',
            '--compatibility',
            '-f',
            'docker-compose.yml',
            'up',
            '--build',
            '--remove-orphans',
            '--force-recreate',
            '-d',
            'web',
          ],
          {
            cwd: runtimeResource(root, 'config/system'),
            env: { ...environment, ...main },
            timeout: 180000,
          },
        );
      }
    });
  }
}
