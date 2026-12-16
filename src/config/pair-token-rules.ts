export type PairTokenRule = {
  address: string;
  group: string;
  minimum: bigint;
  kind: 'stable' | 'asset';
};

const rule = (address: string, group: string, minimum: bigint, kind: PairTokenRule['kind']): PairTokenRule => ({ address: address.toLowerCase(), group, minimum, kind });

// Canonical/bridged assets are matched by network and contract address, never by a token's claimed symbol.
const RULES: Record<number, PairTokenRule[]> = {
  56: [
    rule('0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', 'WBNB', 10n, 'asset'),
    rule('0x55d398326f99059ff775485246999027b3197955', 'USDT', 10000n, 'stable'),
    rule('0xe9e7cea3dedca5984780bafc599bd69add087d56', 'BUSD', 10000n, 'stable'),
    rule('0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', 'USDC', 10000n, 'stable'),
    rule('0x2170ed0880ac9a755fd29b2688956bd959f933f8', 'ETH', 10n, 'asset'),
    rule('0x4db5a66e937a9f4473fa95b1caf1d1e1d62e29ea', 'WETH', 10n, 'asset'),
  ],
  1: [
    rule('0xdac17f958d2ee523a2206206994597c13d831ec7', 'USDT', 10000n, 'stable'),
    rule('0x4fabb145d64652a948d72533023f6e7a623c7c53', 'BUSD', 10000n, 'stable'),
    rule('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'USDC', 10000n, 'stable'),
    rule('0x6b175474e89094c44da98b954eedeac495271d0f', 'DAI', 10000n, 'stable'),
    rule('0xd76b5c2a23ef78368d8e34288b5b65d616b746ae', 'ETH', 10n, 'asset'),
    rule('0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', 'WETH', 10n, 'asset'),
  ],
  8453: [
    rule('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'USDC', 10000n, 'stable'),
    rule('0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca', 'USDC', 10000n, 'stable'),
    rule('0xfde4c96c8593536e31f229ea8f37b2ada2699bb2', 'USDT', 10000n, 'stable'),
    rule('0x4200000000000000000000000000000000000006', 'WETH', 10n, 'asset'),
  ],
  42161: [
    rule('0xaf88d065e77c8cc2239327c5edb3a432268e5831', 'USDC', 10000n, 'stable'),
    rule('0xff970a61a04b1ca14834a43f5de4533ebddb5cc8', 'USDC', 10000n, 'stable'),
    rule('0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', 'USDT', 10000n, 'stable'),
    rule('0x82af49447d8a07e3bd95bd0d56f35241523fbab1', 'WETH', 10n, 'asset'),
  ],
  10: [
    rule('0x0b2c639c533813f4aa9d7837caf62653d097ff85', 'USDC', 10000n, 'stable'),
    rule('0x7f5c764cbc14f9669b88837ca1490cca17c31607', 'USDC', 10000n, 'stable'),
    rule('0x94b008aa00579c1307b0ef2c499ad98a8ce58e58', 'USDT', 10000n, 'stable'),
    rule('0x4200000000000000000000000000000000000006', 'WETH', 10n, 'asset'),
  ],
  137: [
    rule('0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', 'USDC', 10000n, 'stable'),
    rule('0x2791bca1f2de4661ed88a30c99a7a9449aa84174', 'USDC', 10000n, 'stable'),
    rule('0xc2132d05d31c914a87c6611c10748aeb04b58e8f', 'USDT', 10000n, 'stable'),
    rule('0xdab529f40e671a1d4bf91361c21bf9f0c9712ab7', 'BUSD', 10000n, 'stable'),
    rule('0x7ceb23fd6bc0add59e62ac25578270cf1b9f619', 'WETH', 10n, 'asset'),
  ],
};

export function pairTokenRules(chainId: number): PairTokenRule[] {
  return RULES[chainId] ?? [];
}

export function pairTokenRule(chainId: number, address: string): PairTokenRule | undefined {
  const normalized = address.toLowerCase();
  return pairTokenRules(chainId).find(item => item.address === normalized);
}
