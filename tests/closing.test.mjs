import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSessionGame} from '../src/lib/engine/sessions.ts';
import {Sidecar} from '../src/lib/engine/sidecar.ts';
import {Exchange} from '../src/lib/engine/exchange.ts';

function limit(requestId,side,limitPrice,quantity=1){
	return {requestId,type:'limit',side,limitPrice,quantity};
}
function run(g,n){for(let i=0;i<n;i++)g.step()}
const settings={장전:2,장중:4,시간외:2,장후:2};

test('closing conversion only executes remaining quantity and retains original ID',()=>{
	const x=new Exchange({player:{cash:500,shares:0},value:{cash:0,shares:20}});
	x.dispatchAgent('value',limit('a','sell',100,1));
	x.dispatchAgent('value',limit('b','sell',110,4));
	const bid=x.dispatch('player',limit('p','buy',100,4));
	assert.equal(bid.remaining,3);
	x.dispatch('player',limit('other','buy',90));
	const close=x.convertAtClose(bid.orderId);
	assert.equal(close.orderId,bid.orderId);
	assert.equal(close.remaining,1);
	assert.equal(close.trades[0].quantity,2);
	assert.equal(x.account('player').reservedCash,90);
	assert.equal(x.account('player').shares,3);
	assert.equal(x.convertAtClose(bid.orderId).status,'rejected');
});

test('preopen conditional buys convert at close, cancelled and normal limits do not',()=>{
	const g=createSessionGame(42,settings);
	const sim=g.instruments[0].sim;
	const opts={atClose:true};
	sim.order(limit('buy','buy',1),opts);
	const cancel=sim.order(limit('cancel','buy',1),opts);
	sim.order({type:'cancel',requestId:'remove',orderId:cancel.orderId});
	sim.order(limit('rest','buy',1));
	run(g,29);
	assert.equal(sim.summary().position.shares,0);
	run(g,1);
	assert.equal(sim.summary().position.shares,1);
	assert.equal(sim.summary().position.reservedCash,0);
	assert.match(sim.orderHistory()[0].note,/마감 시장가/);
	assert.equal(sim.order(limit('late','buy',1),opts).status,'rejected');
	assert.equal(g.instruments.at(-1).sim.order(limit('coin','buy',1),opts).status,'rejected');
});

test('unfilled conditional sales use closing bids, ordinary fills do not repeat',()=>{
	const g=createSessionGame(42,settings);
	const sim=g.instruments[0].sim;
	run(g,10);
	sim.order(limit('purchase','buy',50000,3),{atClose:true});
	sim.order(limit('sale','sell',60000,2),{atClose:true});
	assert.equal(sim.summary().position.reservedShares,2);
	run(g,20);
	assert.equal(sim.summary().position.shares,1);
	assert.equal(sim.summary().position.reservedShares,0);
	assert.deepEqual(sim.orderHistory().map(o=>o.filled),[3,2]);
});

test('sidecar requires three distinct trade ticks, expires and forgets stale prices',()=>{
	const sc=new Sidecar();
	sc.observe(1,100);
	sc.observe(2,102);
	sc.observe(2,104);
	assert.equal(sc.at(2),null);
	sc.observe(3,103);
	assert.deepEqual(sc.at(3),{side:'buy',remaining:85});
	assert.equal(sc.at(427),null);
	sc.observe(427,100);
	sc.observe(478,97);
	sc.observe(479,96);
	assert.equal(sc.at(479),null);
	sc.observe(480,90);
	assert.equal(sc.at(480).side,'sell');
});
test('new orders are blocked only for the overheated direction and instrument',()=>{
	const g=createSessionGame(42);
	const seen=new Set();
	for(let i=0;i<1350 && seen.size<2;i++){
		g.step();
		for(const {sim} of g.instruments){
			const halt=sim.summary().sidecar;
			if(!halt || seen.has(halt.side)) continue;
			seen.add(halt.side);
			assert.match(sim.order(limit('blocked',halt.side,1)).reason,/사이드카/);
			assert.doesNotMatch(sim.order(limit('other',halt.side==='buy'?'sell':'buy',1)).reason??'',/사이드카/);
			assert.equal(g.instruments.at(-1).sim.summary().sidecar,null);
		}
	}
	assert.equal(seen.size,2);
});

test('regular close releases unsold shares and coin cash without carrying limits',()=>{
	const g=createSessionGame(42,settings);
	const sim=g.instruments[0].sim;
	const coin=g.instruments.at(-1).sim;
	run(g,10);
	sim.order(limit('buy','buy',50000,3));
	sim.order(limit('sell','sell',60000,2));
	coin.order(limit('coin','buy',1,3));
	assert.equal(sim.summary().position.reservedShares,2);
	assert.equal(coin.summary().position.reservedCash,3);
	run(g,20);
	assert.equal(sim.summary().position.shares,3);
	assert.equal(sim.summary().position.reservedShares,0);
	assert.equal(coin.summary().position.reservedCash,0);
	for(const item of [sim,coin]){
		assert.equal(item.orderHistory().at(-1).note,'장 마감 만료');
		assert.equal(item.orderHistory().at(-1).status,'cancelled');
	}
	run(g,30);
	assert.equal(sim.summary().position.orders.length,0);
});

test('sidecar scales with regular hours and ends no later than the closing tick',()=>{
	const sc=new Sidecar();
	sc.reset(0,850,true);
	sc.observe(1,100); sc.observe(2,101); sc.observe(3,103);
	assert.equal(sc.at(3).remaining,60);
	assert.equal(sc.status(3).level,'투자주의');
	assert.equal(sc.status(153).level,null);
	assert.equal(sc.at(303),null);
	sc.observe(840,100); sc.observe(841,101); sc.observe(842,97);
	assert.equal(sc.at(842).remaining,2);
	assert.equal(sc.at(850),null);
});

test('escalation continues during sidecar and warning outlasts the VI auction',()=>{
	const sc=new Sidecar();
	sc.reset(0,1200,true);
	sc.observe(1,100); sc.observe(2,101); sc.observe(3,103);
	sc.observe(4,107);
	assert.equal(sc.status(4).mode,'VI');
	assert.equal(sc.status(79).mode,null);
	assert.equal(sc.status(79).level,'투자경고');
	assert.equal(sc.status(79).creditBlocked,true);
	assert.equal(sc.status(304).creditBlocked,false);
	sc.observe(310,100); sc.observe(311,101); sc.observe(312,86);
	assert.equal(sc.status(312).mode,'거래정지');
	assert.equal(sc.status(437).mode,null);
	assert.equal(sc.status(1199).level,'투자위험');
	sc.reset();
	assert.equal(sc.status(1200).creditBlocked,false);
});

test('VI preserves resting limits, settles at one price and releases cancelled amounts',()=>{
	const x=new Exchange({player:{cash:1000,shares:0},retail:{cash:0,shares:30}});
	x.dispatchAgent('retail',limit('s','sell',110,8));
	x.dispatch('player',limit('before','buy',95,2));
	x.beginVolatilityAuction();
	const cancel=x.dispatch('player',limit('undo','buy',120),true,true);
	x.dispatch('player',{type:'cancel',requestId:'cancel',orderId:cancel.orderId});
	x.dispatch('player',limit('vi','buy',115,3),true,true);
	assert.equal(x.account('player').reservedCash,535);
	assert.equal(x.price,null);
	const result=x.clearAuction(100);
	assert.equal(result.trades[0].price,110);
	assert.equal(x.account('player').cash,670);
	assert.equal(x.account('player').reservedCash,190);
	assert.equal(x.account('retail').reservedShares,5);
	assert.deepEqual(x.quote().asks,[{price:110,quantity:5}]);
});
