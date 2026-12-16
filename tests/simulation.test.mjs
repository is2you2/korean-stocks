import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/lib/engine/simulation.ts';

test('warmup is reproducible and player retries do not inflate OHLCV', () => {
	const sim = new Simulation();
	const before = sim.snapshot();
	assert.deepEqual(before,new Simulation().snapshot());
	assert.ok(sim.snapshot('틱').candles.length > 10);
	const command = {requestId:'1', type:'market',side:'buy',quantity:1,maxSpend:20000};
	const trade = sim.order(command).trades[0];
	sim.order(command);
	const after = sim.snapshot();
	assert.equal(after.candles.at(-1).volume,before.candles.at(-1).volume+1);
	assert.equal(after.candles.at(-1).close,trade.price);
	assert.equal(after.player.shares,1);
	assert.equal(after.player.cash,before.player.cash-trade.price);
});

for(const seed of [1,42,2026]) test('autonomous market for 9000 ticks, seed '+seed, () => {
	const sim = new Simulation({seed,warmup:0});
	assert.equal(sim.snapshot().lastPrice,null);
	let previous = 0;
	for(let i=0;i<30;i++){
		for(let j=0;j<300;j++) sim.step();
		const s = sim.snapshot();
		assert.ok(s.bids.length && s.asks.length);
		assert.ok(s.candles.at(-1).start>previous);
		previous=s.candles.at(-1).start;
		assert.ok(s.candles.length<=240);
		assert.equal(s.lastPrice,s.candles.at(-1).close);
		assert.ok(s.candles.every(c=>c.volume>0 && c.low<=Math.min(c.open,c.close) && c.high>=Math.max(c.open,c.close)));
	}
});

import { tickSize } from '../src/lib/engine/tick.ts';

test('maker quotes and trades respect each price band', () => {
	for (const reference of [2000,5000,20000,50000,200000,500000]) {
		const sim = new Simulation({reference,warmup:0});
		for (let i=0;i<100;i++) {
			sim.step();
			const {bids,asks,lastPrice}=sim.snapshot();
			assert.ok(bids.length && asks.length && lastPrice);
			for (const price of [bids[0].price,asks[0].price,lastPrice]) assert.equal(price % tickSize(price),0);
		}
	}
});

test('five live ask levels can be swept by a single player order', () => {
	const sim = new Simulation({playerCash:100_000_000});
	const { asks, bids } = sim.snapshot();
	assert.equal(asks.length, 5);
	assert.equal(bids.length, 5);
	const quantity = asks.reduce((sum, level) => sum + level.quantity, 0);
	const result = sim.order({ requestId:'sweep', side:'buy', type:'market', quantity, maxSpend:100000000 });
	assert.deepEqual(result.trades.map(({price,quantity})=>({price,quantity})), asks);
	assert.equal(sim.snapshot().asks.length, 0);
});
