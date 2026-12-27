import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaults} from '../src/lib/engine/simulation.ts';
import {createSessionGame} from '../src/lib/engine/sessions.ts';
import {capture,diff,restore,execute} from '../src/lib/multi/protocol.ts';

const a='guest-a',b='guest-b';
function advance(g,ticks){for(let i=0;i<ticks;i++)g.step()}
function buy(requestId,quantity){
	return {type:'market',side:'buy',maxSpend:5000000,quantity,requestId};
}
const wire=x=>JSON.parse(JSON.stringify(x));

test('one book matches two guests, journals both fills and isolates reservations and retries',()=>{
	const g=createSessionGame(42);
	for(const id of [a,b,'guest-c'])assert.ok(g.join(id));
	const s=g.instruments[0].sim;
	s.order(buy('open',5),{},a);
	assert.equal(g.instruments[1].sim.summary(a).position.reservedCash,5*s.summary().price);
	assert.equal(s.summary(b).position.reservedCash,0);
	advance(g,150);
	assert.equal(s.summary(a).position.shares,5);
	const price=s.summary().price;
	const sell=s.order({type:'limit',side:'sell',quantity:4,limitPrice:price,requestId:'shared'},{},a);
	assert.equal(sell.status,'open');
	assert.equal(s.order({type:'cancel',orderId:sell.orderId,requestId:'cancel'},{},b).status,'rejected');
	const cash=s.summary(a).position.cash;
	const result=s.order(buy('shared',2),{},b);
	assert.equal(result.trades[0].sellOrderId,sell.orderId);
	assert.equal(s.order(buy('shared',2),{},b),result);
	assert.equal(s.summary(a).position.cash,cash+2*price);
	assert.equal(s.orderHistory(a).at(-1).filled,2);
	assert.equal(s.orderHistory(b).length,1);
	assert.equal(s.summary(b).position.cash,5000000-2*price);
	assert.equal(s.summary().position.cash,5000000);
	assert.equal(s.orderHistory().length,0);
	assert.equal(s.summary('guest-c').position.shares,0);
	g.leave(a);
	assert.equal(g.join(a),false);
	assert.deepEqual(s.orderHistory(a),[]);
	assert.equal(s.summary(a).position.reservedShares,0);
	assert.equal(g.ranking().length,3);
});

test('guest margin, stale messages, conditional expiration and room capacity',()=>{
	const g=createSessionGame(42,{장전:2,장중:4,시간외:2,장후:2},1);
	for(let i=0;i<15;i++)assert.ok(g.join('guest-'+i));
	assert.equal(g.join(a),false);
	const owner='guest-1';
	advance(g,10);
	const command={requestId:'external',type:'limit',side:'buy',quantity:1,limitPrice:1};
	const request={type:'order',session:1,phase:'장전',seq:1,index:0,command,atClose:true};
	assert.match(execute(g,owner,request),/변경/);
	assert.match(execute(g,owner,{...request,phase:'장중',owner:'player',source:'반대매매'}),/접수/);
	assert.equal(g.instruments[0].sim.summary().position.reservedCash,0);
	assert.equal(g.marginBuy(0,1,'m','guest-2').status,'filled');
	assert.equal(g.risk().debt,0);
	assert.ok(g.risk('guest-2').debt>0);
	advance(g,20);
	assert.match(g.instruments[0].sim.orderHistory(owner)[0].note,/마감 시장가/);
	advance(g,20);
	assert.ok(g.snapshot().finished);
	assert.equal(g.ranking().length,16);
	assert.ok(g.ranking().every(({score})=>Number.isFinite(score)));
	assert.equal(g.join('guest-late'),false);
});

test('ordered state deltas reconstruct private snapshots through view, phase and calendar changes',()=>{
	const g=createSessionGame(42,{장전:2,장중:30,시간외:2,장후:2});
	g.join(a);g.join(b);
	let prev,client;
	for(let i=0;i<200;i+=4){
		if(i===4)g.instruments[3].sim.order(buy('private',1),{},a);
		if(i===12)g.instruments[2].sim.order(buy('other',1),{},b);
		const view=i<60?{index:1,period:'일'}:i<144?{index:3,period:'틱'}:{index:0,period:'월'};
		const current=capture(g,a,view,[],prev);
		client=restore(wire(diff(current,prev)),client);
		assert.deepEqual(wire(client),wire(capture(g,a,view,[])));
		assert.deepEqual(client.history[2],[]);
		prev=current;
		advance(g,4);
	}
});

test('a guest claim ends play for everyone and only the winning account gets the win message',()=>{
	const cash=defaults.playerCash;
	try{
		defaults.playerCash=101000000;
		const game=createSessionGame(42);
		game.join(a);game.join(b);
		game.instruments[0].sim.order(buy('pending',1),{},b);
		assert.equal(game.claim(b),false);
		assert.equal(game.claim(a),true);
		assert.equal(game.ranking()[0].owner,a);
		assert.equal(game.snapshot().won,false);
		const view={index:0,period:'일'};
		assert.ok(capture(game,a,view,[]).economy.won);
		const other=capture(game,b,view,[]);
		assert.ok(other.economy.finished);
		assert.equal(other.economy.won,false);
		assert.equal(other.market.player.reservedCash,0);
		assert.equal(other.history[0][0].status,'cancelled');
	}finally{defaults.playerCash=cash}
});
