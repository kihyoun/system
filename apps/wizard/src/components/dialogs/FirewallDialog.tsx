import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  MenuItem,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TableSortLabel,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { firewallText } from '../../i18n/firewall';

interface WhitelistEntry {
  id: string;
  network: string;
  description: string;
  createdAt: string;
}
interface Policy {
  enabled: boolean;
  ipv4: boolean;
  ipv6: boolean;
  banSeconds: number;
  threshold: number;
  publicPorts: number[];
  restrictedPorts: number[];
  whitelist: WhitelistEntry[];
}
interface Ban {
  address: string;
  reason: string;
  port?: number;
  source: string;
  createdAt: string;
  expiresAt: string;
}
interface Event {
  id: string;
  at: string;
  kind: string;
  address?: string;
  port?: number;
  source: string;
}
interface Status {
  state: string;
  support: { ufw: string; fail2ban: string };
  policy: Policy;
  staged: boolean;
  statistics: Record<string, number | boolean>;
}

const tabs = ['overview', 'policy', 'bans', 'whitelist', 'logs'];
const counters = [
  'blockedPackets',
  'uniqueBlocked',
  'activeBans',
  'historicalBanEvents',
  'historicalUniqueBans',
  'whitelistEntries',
];
const banColumns = [
  'address',
  'version',
  'reason',
  'port',
  'source',
  'createdAt',
  'expiresAt',
  'remaining',
];
const kinds = ['blocked', 'automatic-ban', 'manual-ban', 'unban', 'whitelist', 'configuration'];
const changedPolicy = (policy: Policy) =>
  Object.fromEntries(Object.entries(policy).filter(([name]) => name !== 'whitelist'));
const ports = (value: string) =>
  value.trim()
    ? value
        .trim()
        .split(/[\s,]+/)
        .map(Number)
    : [];
const localTime = (value: string) => new Date(value).toLocaleString();
const emptyFilters = { address: '', port: '', kind: '', from: '', to: '' };

export default function FirewallDialog({
  sync,
  onClose,
}: {
  sync: { diagnosticRequest(route: string, body?: object): Promise<any> };
  onClose: () => void;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language || 'en';
  const text = (value: string) => firewallText(locale, value);
  const call = (operation: string, body: object = {}) =>
    sync.diagnosticRequest('/firewall/' + operation, body);
  const [section, setSection] = useState('overview');
  const [status, setStatus] = useState<Status>();
  const [draft, setDraft] = useState<Policy>();
  const [publicPorts, setPublicPorts] = useState('');
  const [restrictedPorts, setRestrictedPorts] = useState('');
  const [bans, setBans] = useState<Ban[]>([]);
  const [whitelist, setWhitelist] = useState<WhitelistEntry[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [filters, setFilters] = useState(emptyFilters);
  const [editing, setEditing] = useState<Partial<WhitelistEntry>>();
  const [manual, setManual] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [order, setOrder] = useState({ key: 'expiresAt', descending: false });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const loaded = (policy: Policy) => {
    setDraft(policy);
    setPublicPorts(policy.publicPorts.join(', '));
    setRestrictedPorts(policy.restrictedPorts.join(', '));
  };
  const load = async (target = section) => {
    if (target === 'policy') {
      loaded((await call('show')).desired);
    } else if (target === 'bans') {
      setBans(await call('banned'));
    } else if (target === 'whitelist') {
      setWhitelist(await call('whitelist'));
    } else if (target === 'logs') {
      const query = Object.fromEntries(
        Object.entries(filters)
          .filter(([, value]) => value)
          .map(([key, value]) => [
            key,
            key === 'port'
              ? Number(value)
              : key === 'from' || key === 'to'
                ? new Date(value).toISOString()
                : value,
          ]),
      );
      setEvents(await call('logs', query));
    } else {
      setStatus(await call('status'));
    }
  };
  const perform = async (action: () => Promise<void>) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      const code = (failure as { response?: { data?: { code?: string } } }).response?.data?.code;
      setError(
        code?.includes('lock-out') || code?.includes('last-management') ? 'lockout' : 'unavailable',
      );
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    setSearch('');
    setPage(0);
    void perform(() => load(section));
  }, [section, sync]); // Changing the active panel refetches its server-owned data.
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const banValue = (row: Ban, key: string): string | number => {
    if (key === 'version') return row.address.includes(':') ? 6 : 4;
    if (key === 'remaining') return Date.parse(row.expiresAt);
    return row[key as keyof Ban] ?? '';
  };
  const shownBans = useMemo(
    () =>
      bans
        .filter((row) =>
          [row.address, row.source, row.reason]
            .join(' ')
            .toLowerCase()
            .includes(search.toLowerCase()),
        )
        .sort(
          (first, second) =>
            String(banValue(first, order.key)).localeCompare(
              String(banValue(second, order.key)),
              locale,
              { numeric: true },
            ) * (order.descending ? -1 : 1),
        ),
    [bans, search, order, locale],
  );
  const shownWhitelist = whitelist.filter((row) =>
    (row.network + ' ' + row.description).toLowerCase().includes(search.toLowerCase()),
  );
  const form = () =>
    draft
      ? { ...draft, publicPorts: ports(publicPorts), restrictedPorts: ports(restrictedPorts) }
      : undefined;
  const count = (key: string) => Number(status?.statistics[key] ?? 0).toLocaleString(locale);
  const mutate = (operation: string, body: object = {}) =>
    perform(async () => {
      await call(operation, body);
      await load();
    });
  const searchBox = (
    <TextField
      size="small"
      label={text('search')}
      value={search}
      onChange={(event) => {
        setSearch(event.target.value);
        setPage(0);
      }}
    />
  );
  const pagination = (total: number) => (
    <TablePagination
      component="div"
      count={total}
      rowsPerPage={10}
      rowsPerPageOptions={[10]}
      page={Math.min(page, Math.max(0, Math.ceil(total / 10) - 1))}
      onPageChange={(_, value) => setPage(value)}
    />
  );
  const currentPage = <T,>(items: T[]) => {
    const start = Math.min(page, Math.max(0, Math.ceil(items.length / 10) - 1)) * 10;
    return items.slice(start, start + 10);
  };

  return (
    <Dialog open fullWidth maxWidth="lg" onClose={onClose} aria-labelledby="firewall-title">
      <DialogTitle id="firewall-title">{text('title')}</DialogTitle>
      <Tabs
        value={section}
        onChange={(_, value) => setSection(value)}
        variant="scrollable"
        aria-label={text('title')}
      >
        {tabs.map((tab) => (
          <Tab key={tab} label={text(tab)} value={tab} disabled={busy} />
        ))}
      </Tabs>
      <Divider />
      <DialogContent role="tabpanel">
        <Stack spacing={2}>
          {error && <Alert severity="error">{text(error)}</Alert>}
          {notice && <Alert severity="success">{text(notice)}</Alert>}
          {section === 'overview' && status && (
            <>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3}>
                <Typography>
                  {text('installed')}: <strong>{text(status.state)}</strong>
                </Typography>
                <Typography>
                  UFW: <strong>{text(status.support.ufw)}</strong>
                </Typography>
                <Typography>
                  {text('fail2ban')}: <strong>{text(status.support.fail2ban)}</strong>
                </Typography>
              </Stack>
              <Typography>
                {text('publicPorts')}: {status.policy.publicPorts.join(', ') || '—'} ·{' '}
                {text('restrictedPorts')}: {status.policy.restrictedPorts.join(', ') || '—'}
              </Typography>
              <Typography>
                {text('banSeconds')}: {status.policy.banSeconds.toLocaleString(locale)} ·{' '}
                {text('threshold')}: {status.policy.threshold}
              </Typography>
              <Stack direction="row" useFlexGap spacing={2} sx={{ flexWrap: 'wrap' }}>
                {counters.map((key) => (
                  <Typography key={key}>
                    {text(key)}: <strong>{count(key)}</strong>
                  </Typography>
                ))}
              </Stack>
              {status.statistics.historyTruncated && (
                <Alert severity="warning">{text('truncated')}</Alert>
              )}
              {status.staged && <Alert severity="info">{text('pending')}</Alert>}
            </>
          )}
          {section === 'policy' && draft && (
            <>
              <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap' }}>
                {(['enabled', 'ipv4', 'ipv6'] as const).map((key) => (
                  <FormControlLabel
                    key={key}
                    label={text(key)}
                    control={
                      <Checkbox
                        checked={draft[key]}
                        onChange={(_, checked) => setDraft({ ...draft, [key]: checked })}
                      />
                    }
                  />
                ))}
              </Stack>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  label={text('publicPorts')}
                  value={publicPorts}
                  onChange={(event) => setPublicPorts(event.target.value)}
                />
                <TextField
                  label={text('restrictedPorts')}
                  value={restrictedPorts}
                  onChange={(event) => setRestrictedPorts(event.target.value)}
                />
                {(['banSeconds', 'threshold'] as const).map((key) => (
                  <TextField
                    key={key}
                    type="number"
                    label={text(key)}
                    value={draft[key]}
                    onChange={(event) => setDraft({ ...draft, [key]: Number(event.target.value) })}
                  />
                ))}
              </Stack>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <Button
                  disabled={busy}
                  onClick={() =>
                    perform(async () => {
                      await call('verify', form());
                      setNotice('valid');
                    })
                  }
                >
                  {text('verify')}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    perform(async () => {
                      const next = form();
                      if (!next) return;
                      await call('set', changedPolicy(next));
                      await load();
                      setNotice('pending');
                    })
                  }
                >
                  {text('stage')}
                </Button>
                <Button disabled={busy} variant="contained" onClick={() => mutate('apply')}>
                  {text('apply')}
                </Button>
                <Button disabled={busy} onClick={() => mutate('reset')}>
                  {text('reset')}
                </Button>
              </Stack>
            </>
          )}
          {section === 'bans' && (
            <>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                {searchBox}
                <TextField
                  size="small"
                  label={text('address')}
                  value={manual}
                  onChange={(event) => setManual(event.target.value)}
                />
                <Button
                  disabled={busy || !manual.trim()}
                  onClick={() => mutate('ban', { address: manual.trim() })}
                >
                  {text('ban')}
                </Button>
              </Stack>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      {banColumns.map((key) => (
                        <TableCell key={key}>
                          <TableSortLabel
                            active={order.key === key}
                            direction={order.descending ? 'desc' : 'asc'}
                            onClick={() =>
                              setOrder({ key, descending: order.key === key && !order.descending })
                            }
                          >
                            {text(key)}
                          </TableSortLabel>
                        </TableCell>
                      ))}
                      <TableCell>{text('actions')}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {currentPage(shownBans).map((row) => (
                      <TableRow key={row.address}>
                        <TableCell>{row.address}</TableCell>
                        <TableCell>{banValue(row, 'version')}</TableCell>
                        <TableCell>{text(row.reason)}</TableCell>
                        <TableCell>{row.port ?? '—'}</TableCell>
                        <TableCell>{text(row.source)}</TableCell>
                        <TableCell>{localTime(row.createdAt)}</TableCell>
                        <TableCell>{localTime(row.expiresAt)}</TableCell>
                        <TableCell>
                          {Math.ceil(
                            Math.max(0, Date.parse(row.expiresAt) - clock) / 60000,
                          ).toLocaleString(locale)}{' '}
                          min
                        </TableCell>
                        <TableCell>
                          <Button
                            disabled={busy}
                            onClick={() => mutate('unban', { address: row.address })}
                          >
                            {text('unban')}
                          </Button>
                          <Button
                            disabled={busy}
                            onClick={() => mutate('allow', { network: row.address })}
                          >
                            {text('allow')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              {pagination(shownBans.length)}
            </>
          )}
          {section === 'whitelist' && (
            <>
              <Stack direction="row" spacing={2}>
                {searchBox}
                <Button
                  disabled={busy}
                  onClick={() => setEditing({ network: '', description: '' })}
                >
                  {text('add')}
                </Button>
              </Stack>
              {editing && (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                  <TextField
                    size="small"
                    label={text('network')}
                    value={editing.network}
                    onChange={(event) => setEditing({ ...editing, network: event.target.value })}
                  />
                  <TextField
                    size="small"
                    label={text('description')}
                    value={editing.description}
                    onChange={(event) =>
                      setEditing({ ...editing, description: event.target.value })
                    }
                  />
                  <Button
                    disabled={busy || !editing.network}
                    onClick={() =>
                      perform(async () => {
                        await call(editing.id ? 'edit' : 'allow', {
                          id: editing.id,
                          network: editing.network,
                          description: editing.description,
                        });
                        setEditing(undefined);
                        await load();
                      })
                    }
                  >
                    {text(editing.id ? 'edit' : 'add')}
                  </Button>
                  <Button onClick={() => setEditing(undefined)}>{text('cancel')}</Button>
                </Stack>
              )}
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      {['network', 'description', 'created', 'actions'].map((key) => (
                        <TableCell key={key}>{text(key)}</TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {currentPage(shownWhitelist).map((row) => (
                      <TableRow key={row.id}>
                        <TableCell>{row.network}</TableCell>
                        <TableCell>{row.description}</TableCell>
                        <TableCell>{localTime(row.createdAt)}</TableCell>
                        <TableCell>
                          <Button disabled={busy} onClick={() => setEditing(row)}>
                            {text('edit')}
                          </Button>
                          <Button disabled={busy} onClick={() => mutate('remove', { id: row.id })}>
                            {text('remove')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              {pagination(shownWhitelist.length)}
            </>
          )}
          {section === 'logs' && (
            <>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                {(['address', 'port', 'from', 'to'] as const).map((key) => (
                  <TextField
                    key={key}
                    size="small"
                    label={text(key)}
                    type={
                      key === 'from' || key === 'to'
                        ? 'datetime-local'
                        : key === 'port'
                          ? 'number'
                          : 'text'
                    }
                    slotProps={{ inputLabel: { shrink: true } }}
                    value={filters[key]}
                    onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}
                  />
                ))}
                <TextField
                  select
                  size="small"
                  label={text('event')}
                  value={filters.kind}
                  onChange={(event) => setFilters({ ...filters, kind: event.target.value })}
                >
                  <MenuItem value="">{text('all')}</MenuItem>
                  {kinds.map((key) => (
                    <MenuItem key={key} value={key}>
                      {text(key)}
                    </MenuItem>
                  ))}
                </TextField>
                <Button
                  disabled={busy}
                  onClick={() =>
                    perform(async () => {
                      setPage(0);
                      await load();
                    })
                  }
                >
                  {text('filter')}
                </Button>
              </Stack>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      {['time', 'event', 'address', 'port', 'source'].map((key) => (
                        <TableCell key={key}>{text(key)}</TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {currentPage([...events].reverse()).map((row) => (
                      <TableRow key={row.id}>
                        <TableCell>{localTime(row.at)}</TableCell>
                        <TableCell>{text(row.kind)}</TableCell>
                        <TableCell>{row.address ?? '—'}</TableCell>
                        <TableCell>{row.port ?? '—'}</TableCell>
                        <TableCell>{text(row.source)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              {pagination(events.length)}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={() => perform(() => load())}>
          {text('refresh')}
        </Button>
        <Button onClick={onClose}>{text('close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
