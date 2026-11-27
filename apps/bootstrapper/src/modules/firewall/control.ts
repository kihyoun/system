import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { firewallRequire } from './address';
import { firewallObject } from './policy';
import {
  firewallOperations,
  type FirewallOperation,
  type FirewallService,
} from './firewall.service';

const maxRequest = 256 * 1024;
const maxResponse = 8 * 1024 ** 2;
const timeout = 45000;

export function controlPath(state: string): string {
  return path.join(state, '.firewall', 'control.sock');
}

function publicError(error: unknown) {
  return error instanceof Error &&
    /^(?:invalid-|overlapping-|unsafe-)?firewall-[a-z0-9-]{1,100}$/.test(error.message)
    ? error.message
    : 'firewall-operation-unavailable';
}

export function isFirewallOperation(value: unknown): value is FirewallOperation {
  return typeof value === 'string' && firewallOperations.includes(value as FirewallOperation);
}

function readFrame(socket: net.Socket, maximum: number, receive: (raw: string) => void) {
  let buffer = Buffer.alloc(0);
  socket.setTimeout(timeout, () => socket.destroy(Error('firewall-control-timeout')));
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);

    if (buffer.length > maximum) {
      socket.destroy(Error('firewall-control-message-too-large'));
      return;
    }

    const end = buffer.indexOf(10);

    if (end < 0) {
      return;
    }

    socket.pause();
    receive(buffer.subarray(0, end).toString('utf8'));
  });
}

export async function firewallControl(
  state: string,
  operation: FirewallOperation,
  input: unknown,
): Promise<unknown> {
  const filename = controlPath(state);
  const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
  firewallRequire(
    stat?.isSocket() &&
      stat.uid === 0 &&
      (stat.mode & 0o777) === 0o600 &&
      fs.realpathSync(filename) === filename,
    'firewall-host-control-unavailable',
  );
  const message = JSON.stringify({ operation, input }) + '\n';
  firewallRequire(Buffer.byteLength(message) <= maxRequest, 'firewall-control-message-too-large');
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(filename);
    socket.once('connect', () => socket.write(message));
    socket.once('error', reject);
    socket.once('close', () => reject(Error('firewall-host-control-unavailable')));
    readFrame(socket, maxResponse, (raw) => {
      try {
        const response = firewallObject(JSON.parse(raw), ['ok', 'value', 'error']);

        if (response.ok === true) {
          resolve(response.value);
        } else {
          reject(Error(publicError(Error(String(response.error)))));
        }
      } catch (error) {
        reject(error);
      } finally {
        socket.end();
      }
    });
  });
}

export function serveFirewallControl(service: FirewallService): net.Server {
  firewallRequire(
    process.env.LISTEN_PID === String(process.pid) && process.env.LISTEN_FDS === '1',
    'firewall-systemd-socket-required',
  );
  const server = net.createServer((socket) => {
    socket.on('error', () => socket.destroy());
    readFrame(socket, maxRequest, (raw) => {
      try {
        const request = firewallObject(JSON.parse(raw), ['operation', 'input']);
        firewallRequire(isFirewallOperation(request.operation), 'firewall-invalid-operation');
        const value = service.execute(request.operation, request.input, { web: true });
        const response = JSON.stringify({ ok: true, value }) + '\n';
        firewallRequire(
          Buffer.byteLength(response) <= maxResponse,
          'firewall-control-message-too-large',
        );
        socket.end(response);
      } catch (error) {
        socket.end(JSON.stringify({ ok: false, error: publicError(error) }) + '\n');
      }
    });
  });
  server.listen({ fd: 3 });
  return server;
}
