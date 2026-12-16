import type { Network } from '../config/networks.js';
import type { PairWithBalances } from '../discovery/pair-balances.js';
import { pairTokenRules } from '../config/pair-token-rules.js';
import type { TokenMetadata } from '../discovery/token-metadata.js';
import type { ContractInfo } from '../discovery/contract-info.js';

export type TokenRow = TokenMetadata & ContractInfo;
const esc = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ');
const age = (v: number | null) => v === null ? 'Unknown' : v.toFixed(2);

const pairTableHeader = '| # | DEX | Pair Address | token0 | token0 Balance | token1 | token1 Balance | Block Number | Transaction Hash |\n| - | --- | ------------ | ------ | ------------- | ------ | ------------- | ------------ | ---------------- |';

export function renderReport(input: { network: Network; fromBlock: number; toBlock: number; timestamp: Date; pairs: PairWithBalances[]; discoveredPairCount: number; pairsChecked: number; nonzeroPairs: number; belowMinimumExcluded: number; balanceBlock: number; tokens: TokenRow[]; errors: string[]; sessionId?: string; sessionStatus?: string }): string {
  const { network, pairs, tokens } = input;
  const allRules = pairTokenRules(network.chainId);
  const groups = [...new Map(allRules.map(item => [item.group, { name: item.group, addresses: allRules.filter(candidate => candidate.group === item.group).map(candidate => candidate.address) }])).values()];
  const count = (status: string) => tokens.filter(t => t.verification === status).length;
  const rows = [...tokens].sort((a, b) => (a.ageDays ?? Infinity) - (b.ageDays ?? Infinity)).map((t, i) => `| ${i + 1} | ${esc(t.name)} | ${esc(t.symbol)} | \`${t.address}\` | ${t.verification} | ${t.proxy} | [Contract](${network.explorer}/address/${t.address}) | ${age(t.ageDays)} |`).join('\n');
  const pairRow = (p: PairWithBalances, index: number) => `| ${index + 1} | ${p.dex} ${p.version} | [\`${p.pair}\`](${network.explorer}/address/${p.pair}) | \`${p.token0}\` | ${p.token0Balance} | \`${p.token1}\` | ${p.token1Balance} | ${p.blockNumber} | [${p.transactionHash}](${network.explorer}/tx/${p.transactionHash}) |`;
  const groupedPairs = groups.map(group => {
    const matches = pairs.filter(p => group.addresses.includes(p.token0.toLowerCase()) || group.addresses.includes(p.token1.toLowerCase()));
    return matches.length ? `### ${group.name} pairs\n\n${pairTableHeader}\n${matches.map((p, i) => pairRow(p, i)).join('\n')}` : '';
  }).filter(Boolean);
  const listedAddresses = new Set(groups.flatMap(group => group.addresses));
  const otherPairs = pairs.filter(p => !listedAddresses.has(p.token0.toLowerCase()) && !listedAddresses.has(p.token1.toLowerCase()));
  if (otherPairs.length) groupedPairs.push(`### Other pairs\n\n${pairTableHeader}\n${otherPairs.map((p, i) => pairRow(p, i)).join('\n')}`);
  const pairSections = groupedPairs.join('\n\n') || 'No pairs with confirmed nonzero balances.';
  const factories = network.factories.map(f => `- ${f.dex} ${f.version}: \`${f.address}\` — deployment block ${typeof f.deploymentBlock === 'number' ? f.deploymentBlock : 'Unknown'}`).join('\n');

  return `# V2 DEX Token Discovery — ${network.name}\n\n## Scan Summary\n\n- Network: ${network.name}\n- Chain ID: ${network.chainId}\n- Block range: ${input.fromBlock}–${input.toBlock}\n- Scan timestamp: ${input.timestamp.toISOString()}\n- Session ID: ${input.sessionId ?? 'Unknown'}\n- Session status: ${input.sessionStatus ?? 'Unknown'}\n- Discovered pairs: ${input.discoveredPairCount}\n- Pair balances checked: ${input.pairsChecked}/${input.discoveredPairCount}\n- Pairs with nonzero balances for both tokens: ${input.nonzeroPairs}\n- Pairs excluded for zero or unknown balances: ${input.pairsChecked - input.nonzeroPairs}\n- Pairs excluded because at least one token did not exceed its minimum: ${input.belowMinimumExcluded}\n- Pairs included: ${pairs.length}\n- Balance snapshot block: ${input.balanceBlock}\n- Unique tokens in included pairs: ${tokens.length}\n- Verified tokens: ${count('Verified')}\n- Unverified tokens: ${count('Unverified')}\n- Unknown verification status: ${count('Unknown')}\n\n> Every pair must have both token balances above their applicable minimum. Configured stablecoins must exceed 10,000 tokens (nominally $10,000 at $1 each); other tokens, including WBNB, WETH, and ETH, must exceed 10 tokens. No price feeds are queried. Unknown balances or decimals fail the minimum check.\n\n### Factories\n\n${factories}\n\n${input.errors.length ? `## Scan Errors\n\n${input.errors.map(e => `- ${esc(e)}`).join('\n')}\n\n` : ''}## Tokens\n\n| # | Token Name | Symbol | Token Address | Verified | Proxy | Contract Link | Deployment Age (Days) |\n| - | ---------- | ------ | ------------- | -------- | ----- | ------------- | --------------------- |\n${rows || '| — | No tokens with confirmed pair balances | — | — | Unknown | Unknown | — | Unknown |'}\n\n## Associated Pairs\n\nPairs containing more than one listed token appear in each matching group. A pair is included only if both token balances exceed their applicable minimums.\n\n${pairSections}\n`;
}
