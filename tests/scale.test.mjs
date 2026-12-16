import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../src/lib/engine/economy.ts';
import { groups } from '../src/lib/engine/exchange.ts';
import { defaults } from '../src/lib/engine/simulation.ts';

test('all instruments have valid profiles and 16 sector portfolios conserve total supply',()=>{
	const game=createGame(42);
	const stocks=game.instruments.filter(item=>!item.coin);
	assert.equal(stocks.length,30);
	assert.equal(new Set(stocks.map(x=>x.sector)).size,15);
	assert.equal(game.instruments.length,33);
	assert.equal(new Set(game.instruments.map(item=>item.id)).size,33);
	for(const [i,company] of game.snapshot().companies.entries()){
		if(game.instruments[i].coin) assert.equal(company.profit,null);
		else assert.ok(company.profit>0 && company.report>0);
	}
	function audit(){
		const cash=new Map(), volume=new Map(), botFlow=new Map();
		let total=0;
		for(const {sim,bot} of game.instruments){
			let shares=0;
			for(const a of sim.diagnostics()){
				assert.ok(a.cash>=a.reservedCash && a.shares>=a.reservedShares);
				shares+=a.shares;
				volume.set(a.owner,(volume.get(a.owner)??0)+a.volume);
				if(a.owner==='bot'){
					if(cash.has(bot)) assert.equal(cash.get(bot),a.cash);
					cash.set(bot,a.cash);
					botFlow.set(bot,(botFlow.get(bot)??0)+a.volume);
				} else total+=a.cash;
			}
			assert.equal(shares,defaults.agentShares*4);
		}
		assert.equal(cash.size,16);
		return {total:total+[...cash.values()].reduce((a,b)=>a+b,0),volume,botFlow};
	}
	const initial=audit();
	for(let tick=0;tick<2300;tick++) game.step();
	const end=audit();
	assert.equal(end.total,initial.total);
	assert.equal(groups.length,7);
	for(const name of groups) assert.ok(end.volume.get(name)>0,name);
	for(const amount of end.botFlow.values()) assert.ok(amount>0);
});

test('a 40-share order consumes more ask levels on the thinner book',()=>{
	const {instruments}=createGame();
	function sweep(id){
		const {sim}=instruments.find(item=>item.id===id);
		const result=sim.order({requestId:'depth',type:'market',side:'buy',quantity:40,maxSpend:sim.summary().position.cash});
		assert.equal(result.status,'filled');
		return result.trades.length;
	}
	assert.ok(sweep('square')>sweep('silver'));
});
