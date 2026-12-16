import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMarket } from '../src/lib/engine/market.ts';

test('market shares cash and reservations but isolates positions and orders', () => {
	const listings = createMarket();
	assert.equal(listings.length,33);
	const [a,b] = listings.map(item=>item.sim);
	const cash = a.summary().position.cash;
	const order = a.order({requestId:'reserve',side:'buy',type:'limit',limitPrice:1,quantity:cash});
	assert.equal(b.summary().position.reservedCash,cash);
	assert.equal(b.summary().position.orders.length,0);
	const buy = {requestId:'blocked',side:'buy',type:'market',maxSpend:cash,quantity:1};
	assert.equal(b.order(buy).status,'rejected');
	a.order({requestId:'cancel',type:'cancel',orderId:order.orderId});
	const receipt = b.order({...buy,requestId:'buy'});
	assert.equal(receipt.status,'filled');
	assert.equal(a.summary().position.cash,cash-receipt.trades[0].price);
	assert.equal(a.summary().position.shares,0);
	assert.equal(b.summary().position.shares,1);
});

test('coin uses one won increments independent of stock ticks',()=>{
	const listings = createMarket();
	const cmd={requestId:'one',type:'limit',side:'buy',limitPrice:2001,quantity:1};
	assert.equal(listings[0].sim.order(cmd).status,'rejected');
	assert.notEqual(listings.at(-1).sim.order(cmd).status,'rejected');
});

test('resting buy below last price fills later and updates the journal once', () => {
	const {sim} = createMarket()[0];
	const {lastPrice}=sim.snapshot();
	const command={requestId:'wait',type:'limit',side:'buy',quantity:1,limitPrice:lastPrice-10};
	assert.equal(sim.order(command).status,'open');
	assert.equal(sim.summary().position.reservedCash,command.limitPrice);
	for(let i=0;i<500 && !sim.summary().position.shares;i++) sim.step();
	sim.order(command);
	const history = sim.orderHistory();
	assert.equal(history.length,1);
	assert.equal(history[0].status,'filled');
	assert.equal(history[0].filled,1);
	assert.equal(history[0].value,command.limitPrice);
	assert.equal(sim.summary().position.reservedCash,0);
});

test('partially filled buy and sell release only the cancelled remainder', () => {
	const {sim}=createMarket()[0];
	const {asks}=sim.snapshot();
	const first=asks[0];
	const buy=sim.order({requestId:'buy',type:'limit',side:'buy',quantity:first.quantity+3,limitPrice:first.price});
	assert.equal(sim.summary().position.reservedCash,3*first.price);
	sim.order({requestId:'cancelBuy',type:'cancel',orderId:buy.orderId});
	assert.equal(sim.summary().position.reservedCash,0);
	const sell=sim.order({requestId:'sell',type:'limit',side:'sell',quantity:first.quantity,limitPrice:100000});
	assert.equal(sim.summary().position.reservedShares,first.quantity);
	sim.order({requestId:'cancelSell',type:'cancel',orderId:sell.orderId});
	assert.equal(sim.summary().position.reservedShares,0);
	assert.equal(sim.summary().position.shares,first.quantity);
	assert.deepEqual(sim.orderHistory().map(o=>[o.status,o.filled]),[['cancelled',first.quantity],['cancelled',0]]);
});

test('weighted cost follows actual fills, survives partial sales and resets after exit', () => {
	const {sim} = createMarket()[0];
	const {asks} = sim.snapshot();
	const quantity = asks[0].quantity + 1;
	const trade = (side,qty,id) => sim.order({requestId:id, type:'market', side, quantity:qty, maxSpend:sim.summary().position.cash});
	const order = trade('buy',quantity,'buy');
	assert.equal(order.trades.length,2);
	const expected = (asks[0].quantity*asks[0].price+asks[1].price)/quantity;
	assert.equal(sim.summary().position.averagePrice,expected);
	trade('sell',1,'partial');
	assert.equal(sim.summary().position.averagePrice,expected);
	trade('sell',quantity-1,'exit');
	assert.equal(sim.summary().position.averagePrice,0);
	const entry = trade('buy',1,'new');
	assert.equal(sim.summary().position.averagePrice,entry.trades[0].price);
});
