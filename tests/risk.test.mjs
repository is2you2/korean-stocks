import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGame} from '../src/lib/engine/economy.ts';
import {createMarket} from '../src/lib/engine/market.ts';
import {MarginAccount,dueDay,rules} from '../src/lib/engine/risk.ts';

function until(game,condition){
	for(let i=0;i<400;i++){
		if(condition(game.snapshot())) return;
		game.step();
	}
	assert.fail('calendar boundary not reached');
}
const buy=(sim,quantity=5)=>sim.order({type:'market',side:'buy',quantity,maxSpend:sim.summary().position.cash,requestId:'b'});
const sell=(quantity,requestId='s')=>({type:'market',side:'sell',quantity,requestId});
const bid=(requestId)=>({type:'limit',side:'buy',quantity:2,limitPrice:1,requestId});

test('Friday close expires all limits, freezes stocks through weekend, queues and cancels for Monday',()=>{
	const g=createGame();
	const stock=g.instruments[0].sim, coin=g.instruments.at(-1).sim;
	until(g,s=>s.day%7===4 && s.open);
	stock.order(bid('day'));
	stock.order(bid('second'));
	until(g,s=>!s.open);
	assert.equal(stock.summary().position.reservedCash,0);
	const last=stock.snapshot().candles;
	const other=coin.snapshot().candles;
	const pending=stock.order({type:'market',side:'buy',quantity:1,maxSpend:50000,requestId:'closed'});
	assert.equal(stock.summary().position.reservedCash,50000);
	assert.equal(stock.orderHistory().at(-1).waiting,'개장');
	stock.order({type:'cancel',requestId:'undo',orderId:pending.orderId});
	assert.equal(stock.summary().position.reservedCash,0);
	stock.order({type:'limit',side:'buy',quantity:1,limitPrice:50000,requestId:'again'});
	until(g,s=>s.day%7===0 && !s.open);
	assert.deepEqual(stock.snapshot().candles,last);
	assert.notDeepEqual(coin.snapshot().candles,other);
	assert.equal(stock.summary().position.shares,0);
	until(g,s=>s.open);
	assert.equal(stock.summary().position.shares,1);
	assert.equal(stock.summary().position.reservedCash,0);
});

test('protective pair reserves once and fills on actual trade crossing either boundary',()=>{
	const g=createGame(42);
	const s=g.instruments[0].sim;
	buy(s);
	const price=s.summary().price;
	const r=s.order(sell(5),{take:price+10,stop:price-10});
	assert.equal(s.summary().position.reservedShares,5);
	assert.equal(s.order(sell(1,'extra')).status,'rejected');
	for(let i=0;i<5;i++)g.step();
	const order=s.orderHistory().find(o=>o.id===r.orderId);
	assert.equal(order.filled,5);
	assert.ok(['익절 발동','손절 발동'].includes(order.note));
	assert.equal(s.summary().position.shares,0);
	assert.equal(s.summary().position.reservedShares,0);
});

test('immediate stop activates limit sell once, holder can cancel remainder',()=>{
	const s=createGame().instruments[0].sim;
	buy(s);
	const r=s.order({type:'limit',side:'sell',quantity:5,limitPrice:50000,requestId:'exit'},{stop:20000});
	assert.equal(s.orderHistory().at(-1).note,'손절 발동');
	assert.equal(s.summary().position.reservedShares,5);
	s.order({type:'cancel',orderId:r.orderId,requestId:'cancel'});
	assert.equal(s.summary().position.reservedShares,0);
});

test('margin uses filled amount only, duplicate requests cannot draw twice, debt accrues then settles',()=>{
	const game=createGame();
	assert.equal(dueDay(4),8);
	const r=game.marginBuy(0,10000,'leveraged');
	assert.equal(game.marginBuy(0,10000,'leveraged'),r);
	const cost=r.trades.reduce((total,t)=>total+t.quantity*t.price,0);
	assert.ok(r.remaining>0);
	assert.equal(game.risk().principal,Math.floor(cost/2));
	assert.equal(game.risk().lender+game.risk().debt,rules.lenderCash);
	until(game,s=>s.day===9);
	assert.equal(game.risk().interest,Math.ceil(Math.floor(cost/2)*.001));
	until(game,s=>s.day===10 && s.open);
	assert.equal(game.risk().debt,0);
	assert.ok(game.risk().lender>rules.lenderCash);
	assert.equal(game.marginBuy(30,1,'coin').status,'rejected');
});

test('debt settlement cancels reservations, retries limited liquidity, preserves residual debt on bankruptcy',()=>{
	const wallet={cash:1500000,reservedCash:0};
	const items=createMarket(200,42,wallet);
	const risk=new MarginAccount(wallet,items);
	const sim=items[0].sim;
	risk.buy(0,90,'borrow',0,true);
	sim.order(bid('gtc'));
	// Stress fixture: exhaust bids, then model a separate cash loss.
	sim.order(sell(85));
	wallet.cash=2;
	risk.check(1,true);
	assert.equal(wallet.reservedCash,0);
	assert.equal(risk.snapshot().liquidating,true);
	assert.equal(sim.order(bid('blocked')).status,'rejected');
	assert.ok(risk.snapshot().debt>0);
	assert.equal(risk.snapshot().bankrupt,true);
});

test('forced sales consume limited bids and repay the remainder after liquidity returns',()=>{
	const wallet={cash:2000000,reservedCash:0};
	const items=createMarket(200,42,wallet);
	const risk=new MarginAccount(wallet,items);
	const sim=items[0].sim;
	for(let i=0;i<5;i++) {
		risk.buy(0,80,String(i),0,true);
		sim.step();
	}
	assert.ok(sim.summary().position.shares>300);
	risk.check(2,true);
	assert.ok(risk.snapshot().debt>0);
	assert.ok(!risk.snapshot().bankrupt);
	assert.equal(sim.summary().position.orders.length,0);
	assert.equal(sim.snapshot().bids.length,0);
	const remaining=risk.snapshot().debt;
	risk.check(2,true);
	assert.equal(risk.snapshot().debt,remaining);
	for(let i=0;i<5 && risk.snapshot().debt;i++) {
		sim.step();
		risk.check(2,true);
	}
	assert.equal(risk.snapshot().debt,0);
	assert.ok(sim.orderHistory().filter(o=>o.source==='반대매매').length>=2);
	assert.ok(sim.summary().position.shares>0);
});

test('forced liquidation freezes only margin through the next session',()=>{
	const wallet={cash:2000000,reservedCash:0};
	const items=createMarket(200,42,wallet);
	const risk=new MarginAccount(wallet,items,true);
	const sim=items[0].sim;
	for(let i=0;i<5;i++){
		risk.buy(0,80,String(i),1,true);
		sim.step();
	}
	risk.check(3,true);
	for(let i=0;i<5 && risk.snapshot().debt;i++){
		sim.step();
		risk.check(3,true);
	}
	assert.equal(risk.snapshot().debt,0);
	assert.equal(risk.snapshot().frozenThrough,4);
	assert.match(risk.buy(0,1,'blocked',4,true).reason,/미수동결/);
	assert.equal(sim.order(sell(1,'cash-sale')).status,'filled');
	risk.check(5,true);
	assert.equal(risk.snapshot().frozenThrough,0);
});
