import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Exchange } from '../src/lib/engine/exchange.ts';

const ids = ['a','b','c'];
function setup() {
	const market = new Exchange(Object.fromEntries(ids.map(id => [id, { cash: 1000, shares: 10 }])));
	let serial = 0;
	const send = (id, command) => market.dispatch(id, {requestId: String(++serial), ...command});
	const limit = (id, side, quantity, limitPrice) => send(id, {type:'limit', side, quantity, limitPrice});
	return {market, send, limit};
}

test('price then FIFO, depth aggregation, market remainder cancellation', () => {
	const {market, send, limit} = setup();
	limit('b','sell',3,101);
	limit('c','sell',2,100);
	limit('b','sell',1,100);
	assert.deepEqual(market.quote().asks, [{price:100,quantity:3},{price:101,quantity:3}]);
	const r = send('a',{type:'market',side:'buy',quantity:9,maxSpend:502});
	assert.deepEqual(r.trades.map(t=>[t.sellOrderId,t.price,t.quantity]), [[2,100,2],[3,100,1],[1,101,2]]);
	assert.equal(r.remaining,4);
	assert.equal(r.status,'cancelled');
	assert.equal(market.account('a').cash,498);
	assert.equal(market.account('b').reservedShares,1);
	assert.equal(market.quote().lastPrice,101);
	assert.deepEqual(market.quote().bids,[]);
});

test('price improvement, reserved funds, partial sell and owner-only cancellation', () => {
	const {market, send, limit} = setup();
	limit('b','sell',2,90);
	limit('c','sell',2,105);
	const order = limit('a','buy',10,100);
	assert.equal(order.remaining,8);
	assert.equal(market.account('a').reservedCash,800);
	assert.equal(market.account('a').cash,820);
	assert.equal(limit('a','buy',1,21).status,'rejected');
	assert.equal(limit('c','sell',9,95).status,'rejected');
	assert.equal(limit('c','sell',3,95).trades[0].price,100);
	assert.equal(market.account('a').reservedCash,500);
	const cancel = {type:'cancel',orderId:order.orderId};
	assert.equal(send('b',cancel).status,'rejected');
	assert.equal(send('a',cancel).remaining,5);
	assert.equal(market.account('a').reservedCash,0);
	assert.equal(market.account('a').cash,520);
});

test('self-cross cancels incoming remainder and retries do not repeat fills', () => {
	const {market,send,limit} = setup();
	limit('a','buy',1,90);
	limit('b','buy',1,100);
	const cmd = {requestId:'retry',type:'limit',side:'sell',quantity:3,limitPrice:85};
	const r = send('a',cmd);
	assert.equal(r.status,'cancelled');
	assert.equal(r.remaining,2);
	assert.equal(send('a',cmd),r);
	assert.equal(market.account('a').shares,9);
	assert.equal(market.quote().asks.length,0);
	assert.equal(send('c',cmd).trades.length,1);
});

test('malformed orders leave book untouched', () => {
	const {market,send,limit} = setup();
	for (const n of [0,-1,1.5,NaN,Infinity,'1',undefined,Number.MAX_SAFE_INTEGER+1]) {
		assert.equal(limit('a','buy',n,10).status,'rejected');
		assert.equal(limit('a','sell',1,n).status,'rejected');
		assert.equal(send('a',{type:'market',side:'buy',quantity:1,maxSpend:n}).status,'rejected');
	}
	assert.equal(limit('a','sell',2,Number.MAX_SAFE_INTEGER).status,'rejected');
	assert.deepEqual(market.quote(),{lastPrice:null,bids:[],asks:[]});
});

test('5000 seeded commands preserve supply and exact reservations after every step', () => {
	const {market,send,limit} = setup();
	let seed = 20261216;
	const random = n => Math.floor(((seed = (Math.imul(seed,1664525)+1013904223)>>>0)/2**32)*n);
	for(let i=0;i<5000;i++){
		const id=ids[random(3)], side=random(2)?'buy':'sell', quantity=random(6)+1;
		const orders=market.account(id).orders;
		const action=random(5);
		if(action===0 && orders.length) send(id,{type:'cancel',orderId:orders[random(orders.length)].id});
		else if(action===1) send(id,{type:'market',side,quantity,maxSpend:random(500)+1});
		else limit(id,side,quantity,90+random(21));
		let cash=0, shares=0;
		for(const owner of ids){
			const a=market.account(owner);
			cash+=a.cash;
			shares+=a.shares;
			assert.ok(a.cash>=a.reservedCash && a.shares>=a.reservedShares);
			assert.equal(a.reservedCash,a.orders.reduce((s,o)=>s+(o.side==='buy'?o.price*o.remaining:0),0));
			assert.equal(a.reservedShares,a.orders.reduce((s,o)=>s+(o.side==='sell'?o.remaining:0),0));
		}
		assert.equal(cash,3000);
		assert.equal(shares,30);
		const {bids,asks}=market.quote();
		if(bids.length && asks.length) assert.ok(bids[0].price<asks[0].price);
	}
});

import { nextPrice, tickSize } from '../src/lib/engine/tick.ts';

test('KRX tick boundaries are reversible and off-grid limit prices are rejected', () => {
	const exchange = new Exchange({ a: {cash: 10000000, shares: 10} });
	for (const [price, below, above] of [[2000,1,5],[5000,5,10],[20000,10,50],[50000,50,100],[200000,100,500],[500000,500,1000]]) {
		assert.equal(tickSize(price),above);
		assert.equal(nextPrice(price,-1),price-below);
		assert.equal(nextPrice(price-below,1),price);
		assert.equal(nextPrice(price,1),price+above);
		const submit = limitPrice => exchange.dispatch('a',{type:'limit',side:'buy',quantity:1,limitPrice,requestId:String(limitPrice)});
		assert.equal(submit(price+1).status,'rejected');
		assert.equal(submit(price).status,'open');
	}
});
