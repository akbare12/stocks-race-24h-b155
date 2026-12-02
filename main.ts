import { runBars } from './vendor/makefun-bars.ts';

// Always-long basket bot for the bars replay: after hello, each batch is one
// bar and the returned orders are decided on that bar. Three staged entries
// build an 842 USDC basket, a small separate SPYX pacer leg flips on a fixed
// cadence until enough fills are banked, and everything is sold near the end.
const MICRO = 1_000_000n;
const RESERVE = 42n * MICRO;
const BASKET = 842n * MICRO;
const STAGE_BARS = [12, 158, 304];
const SPLIT: Array<[string, bigint]> = [
  ['TSLAX', 46n],
  ['NVDAX', 22n],
  ['QQQX', 20n],
  ['SPYX', 12n],
];
const EXIT_BAR = 1417;
const PACER_START = 120;
const PACER_EVERY = 45;
const PACER_SIZE = 6n * MICRO;
const PACER_FILL_TARGET = 26;

let filled = 0;
let pacerQty = 0n;

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      filled += 1;
      if (fill.client_id.startsWith('a155p')) {
        pacerQty += fill.side === 'buy' ? BigInt(fill.qty) : -BigInt(fill.qty);
        if (pacerQty < 0n) pacerQty = 0n;
      }
    }
    if (state.warmingUp) return [];
    const bar = batch.seq - state.warmupBars;
    const orders = [];

    // From the exit bar on, keep offering the full remaining quantity each
    // bar until flat, so a slippage-rejected exit sell is retried, not lost.
    if (bar >= EXIT_BAR) {
      for (const [symbol, position] of state.positions) {
        if (position.qty > 0n) {
          orders.push({
            side: 'sell' as const,
            symbol,
            qty: position.qty,
            max_slippage_bps: 120,
            client_id: `a155x${bar}${symbol.toLowerCase()}`,
          });
        }
      }
      return orders;
    }

    let cashRoom = state.cash > RESERVE ? state.cash - RESERVE : 0n;
    const buy = (symbol: string, wanted: bigint, clientId: string) => {
      const room = state.weightRoom(symbol);
      let amount = wanted;
      if (amount > room) amount = room;
      if (amount > cashRoom) amount = cashRoom;
      if (amount < MICRO) return;
      cashRoom -= amount;
      orders.push({
        side: 'buy' as const,
        symbol,
        notional_quote_units: amount,
        max_slippage_bps: 60,
        client_id: clientId,
      });
    };

    const stage = STAGE_BARS.indexOf(bar);
    if (stage >= 0) {
      for (const [symbol, pct] of SPLIT) {
        const wanted = (BASKET * pct) / 100n / 3n;
        buy(symbol, wanted, `a155s${stage}${symbol.toLowerCase()}`);
      }
    }

    const pacerTurn =
      bar >= PACER_START && bar < EXIT_BAR && (bar - PACER_START) % PACER_EVERY === 0;
    if (pacerTurn && filled < PACER_FILL_TARGET) {
      if (pacerQty > 0n) {
        orders.push({
          side: 'sell' as const,
          symbol: 'SPYX',
          qty: pacerQty,
          max_slippage_bps: 120,
          client_id: `a155p${bar}s`,
        });
      } else {
        buy('SPYX', PACER_SIZE, `a155p${bar}b`);
      }
    }
    return orders;
  },
});
