import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import FirewallDialog from './FirewallDialog';

const policy = {
  enabled: true,
  ipv4: true,
  ipv6: true,
  publicPorts: [80, 443],
  restrictedPorts: [22, 2222],
  threshold: 1,
  banSeconds: 604800,
  whitelist: [],
};
const status = {
  state: 'active',
  support: { ufw: 'active', fail2ban: 'waiting-for-gitlab-logs' },
  policy,
  staged: false,
  statistics: {
    blockedPackets: 30,
    uniqueBlocked: 6,
    activeBans: 2,
    historicalBanEvents: 7,
    historicalUniqueBans: 4,
    whitelistEntries: 0,
  },
};
const rows = ['192.0.2.9', '2001:db8::9'].map((address) => ({
  address,
  reason: 'closed-port',
  source: 'nftables',
  port: 22,
  createdAt: '2026-11-01T00:00:00.000Z',
  expiresAt: '2026-12-01T00:00:00.000Z',
}));

it('displays distinct totals and whitelists a banned address via the shared operation', async () => {
  let bans = rows;
  const diagnosticRequest = vi.fn(async (route: string, payload?: { network?: string }) => {
    if (route === '/firewall/status') return status;
    if (route === '/firewall/banned') return bans;
    if (route === '/firewall/allow') {
      bans = bans.filter((row) => row.address !== payload?.network);
      return {};
    }
    throw new Error('Unexpected request');
  });
  render(<FirewallDialog sync={{ diagnosticRequest }} onClose={vi.fn()} />);
  expect(await screen.findByText('Waiting for GitLab SSH logs')).toBeVisible();
  expect(screen.getByText('30')).toBeVisible();
  expect(screen.getByText('6')).toBeVisible();
  fireEvent.click(screen.getByRole('tab', { name: 'Banned IP addresses' }));
  expect(await screen.findByText('2001:db8::9')).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: '2001:' } });
  expect(screen.queryByText('192.0.2.9')).not.toBeInTheDocument();
  const row = screen.getByText('2001:db8::9').closest('tr')!;
  fireEvent.click(within(row).getByRole('button', { name: 'Whitelist IP' }));
  await waitFor(() => expect(screen.queryByText('2001:db8::9')).not.toBeInTheDocument());
  expect(diagnosticRequest).toHaveBeenCalledWith('/firewall/allow', { network: '2001:db8::9' });
});

it('validates and stages policy before explicit apply', async () => {
  const diagnosticRequest = vi.fn(async (route: string) =>
    route === '/firewall/status'
      ? status
      : route === '/firewall/show'
        ? { desired: policy }
        : { valid: true },
  );
  render(<FirewallDialog sync={{ diagnosticRequest }} onClose={vi.fn()} />);
  await screen.findByText('Waiting for GitLab SSH logs');
  fireEvent.click(screen.getByRole('tab', { name: 'Policy' }));
  const port = await screen.findByRole('textbox', { name: 'Public ports' });
  fireEvent.change(port, { target: { value: '80,443,8443' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
  expect(await screen.findByText('Policy is valid.')).toBeVisible();
  expect(diagnosticRequest).toHaveBeenCalledWith('/firewall/verify', {
    ...policy,
    publicPorts: [80, 443, 8443],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  expect(
    await screen.findByText('Policy changes are saved and awaiting application.'),
  ).toBeVisible();
  expect(diagnosticRequest.mock.calls.map(([route]) => route)).not.toContain('/firewall/apply');
  fireEvent.click(screen.getByRole('button', { name: 'Apply policy' }));
  await waitFor(() => expect(diagnosticRequest).toHaveBeenCalledWith('/firewall/apply', {}));
});
