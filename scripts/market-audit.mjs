import { createSessionGame } from '../src/lib/engine/sessions.ts';
import { defaults } from '../src/lib/engine/simulation.ts';
import assert from 'node:assert/strict';

// Shared cash is counted once per sector or portfolio. Credit draws, interest
// payments and defaults are transfers or liabilities, never freshly minted cash.
function audit(game){
	const wallets=new Map();
	let cash=game.loanReserve()+game.risk().lender;
	for(const {id,sim,bot} of game.instruments){
		const {lastPrice,candles,player}=sim.snapshot();
		assert.ok(lastPrice>0 && candles.length<=240,id);
		let supply=0;
		for(const a of [...sim.diagnostics(),{owner:'player',...player}]){
			assert.ok(a.cash>=a.reservedCash && a.reservedCash>=0 && a.shares>=a.reservedShares && a.reservedShares>=0,id+' '+a.owner);
			supply+=a.shares;
			const key=a.owner==='bot'?'sector'+bot:a.owner==='player'||a.shared?a.owner:id+a.owner;
			if(wallets.has(key))assert.equal(wallets.get(key),a.cash);
			wallets.set(key,a.cash);
		}
		assert.equal(supply,defaults.agentShares*4);
	}
	for(const amount of wallets.values())cash+=amount;
	return cash;
}

for(const seed of [1,42,2026]){
	const game=createSessionGame(seed,undefined,10);
	const gaps=new Map();
	const initial=audit(game);
	let maxGap=0;
	for(let tick=1;tick<=18000;tick++){
		game.step();
		if(game.snapshot().open){
			for(const {id,sim} of game.instruments){
				const gap=sim.twoSided?0:(gaps.get(id)??0)+1;
				gaps.set(id,gap);
				maxGap=Math.max(maxGap,gap);
				assert.ok(gap<25,id+' lost liquidity for five seconds');
			}
		}else gaps.clear();
		if(tick%25===0)assert.equal(audit(game),initial);
	}
	const {report}=game.snapshot();
	console.log({seed,ticks:18000,maxOneSidedTicks:maxGap,portfolios:report.length,
		bankrupt:report.filter(f=>f.status==='파산').length});
}
