import { createSessionGame } from '../src/lib/engine/sessions.ts';
import assert from 'node:assert/strict';

// Ten quarterly sessions per seed.
for (const seed of [1,42,2026]) {
	const game = createSessionGame(seed);
	const depleted = new Set();
	for (let tick=0; tick<18000; tick++) {
		game.step();
		if (tick%25!==0) continue;
		for (const {id,sim} of game.instruments) {
			const {lastPrice,bids,asks,candles}=sim.snapshot();
			assert.ok(lastPrice>0 && (!game.snapshot().open || (bids.length && asks.length)),id);
			assert.ok(candles.length<=240);
			for (const account of sim.diagnostics()) {
				if (account.cash < lastPrice || !account.shares) depleted.add(id+'-'+account.owner);
			}
		}
	}
	console.log({seed, ticks:18000, sampledDepletions:[...depleted]});
	assert.equal(depleted.size,0);
}
