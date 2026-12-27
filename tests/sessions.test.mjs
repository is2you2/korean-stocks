import { History } from '../src/lib/engine/history.ts';
import { defaults } from '../src/lib/engine/simulation.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Exchange} from '../src/lib/engine/exchange.ts';
import {createSessionGame,durations} from '../src/lib/engine/sessions.ts';

const short = {장전:2,장중:4,시간외:2,장후:2};
function advance(game,n) { for(let i=0;i<n;i++) game.step(); }
function limit(requestId,side,limitPrice,quantity=1) {
	return {type:'limit',side,quantity,limitPrice,requestId};
}

test('opening auction settles at a single price, releases caps and preserves residual priority',()=>{
	const x=new Exchange({player:{cash:10000,shares:0},retail:{cash:0,shares:30},value:{cash:5000,shares:0}});
	x.dispatchAgent('retail',limit('s','sell',95,10),true);
	x.dispatchAgent('retail',limit('s2','sell',105,8),true);
	x.dispatchAgent('value',limit('b','buy',110,10),true);
	x.dispatch('player',{requestId:'market',type:'market',side:'buy',quantity:8,maxSpend:420},true,true);
	x.dispatch('player',limit('rest','buy',85,5),true,true);
	assert.equal(x.price,null);
	assert.deepEqual(x.indicative(100),{price:105,volume:14});
	const {trades,cancelled}=x.clearAuction(100);
	assert.equal(cancelled.length,1);
	assert.ok(trades.every(t=>t.price===105));
	assert.equal(x.account('player').shares,4);
	assert.equal(x.account('player').reservedCash,425);
	assert.equal(x.account('player').cash,9580);
	assert.equal(x.account('retail').cash,1470);
	assert.equal(x.account('retail').reservedShares,0);
	assert.equal(x.account('value').cash,3950);
	assert.deepEqual(x.quote().bids,[{price:85,quantity:5}]);
});

test('pre-open has history and real orders but no trades, keeps the closing book private from incoming orders',()=>{
	const g=createSessionGame(42);
	const sim=g.instruments[0].sim;
	const previous=sim.summary().price;
	const book=sim.snapshot();
	assert.ok(book.bids.length && book.asks.length);
	assert.equal(book.player.cash,5_000_000);
	assert.equal(g.claim(),false);
	assert.equal(g.snapshot().phase,'장전');
	assert.equal(g.snapshot().remaining,30);
	assert.ok(sim.snapshot().candles.length>5);
	assert.ok(g.snapshot().news.length);
	assert.equal(sim.summary().volume,0);
	const order=sim.order(limit('day','buy',50000,2));
	assert.equal(order.status,'open');
	advance(g,149);
	assert.deepEqual(sim.snapshot().bids,book.bids);
	assert.deepEqual(sim.snapshot().asks,book.asks);
	assert.equal(sim.snapshot().indicative,undefined);
	assert.equal(sim.summary().price,previous);
	assert.equal(sim.summary().volume,0);
	g.step();
	assert.equal(g.snapshot().phase,'장중');
	assert.ok(sim.summary().volume>=2);
	assert.ok(sim.snapshot().sessionOpen>0);
	assert.equal(sim.summary().position.shares,2);
	assert.equal(sim.summary().position.reservedCash,0);
});

test('session phases, closing-price-only trading, all limits expire and post-close orders survive until next regular close',()=>{
	const g=createSessionGame(7,short);
	const sim=g.instruments[0].sim;
	sim.order(limit('day','buy',1,2));
	sim.order(limit('second','buy',2,3));
	advance(g,29);
	const lastBook=sim.snapshot();
	g.step();
	assert.equal(g.snapshot().phase,'시간외');
	assert.equal(sim.summary().position.reservedCash,0);
	const close=sim.summary().price;
	assert.equal(sim.order(limit('wrong','buy',1)).status,'rejected');
	assert.equal(sim.order(limit('close','buy',close,20)).status,'open');
	advance(g,10);
	assert.equal(g.snapshot().phase,'장후');
	assert.equal(sim.summary().price,close);
	assert.equal(sim.summary().position.reservedCash,0);
	sim.order(limit('tomorrow','buy',3,4));
	advance(g,10);
	assert.equal(g.snapshot().session,2);
	assert.equal(g.snapshot().day,510);
	assert.deepEqual(sim.snapshot().bids,lastBook.bids);
	assert.deepEqual(sim.snapshot().asks,lastBook.asks);
	assert.equal(g.instruments[0].opening,close);
	assert.equal(sim.summary().volume,0);
	assert.equal(sim.summary().position.reservedCash,12);
	advance(g,30);
	assert.equal(sim.summary().position.reservedCash,0);
});

test('margin uses sessions rather than calendar days and coins trade during preparation',()=>{
	const g=createSessionGame(42,short);
	const coin=g.instruments.at(-1).sim;
	assert.equal(coin.order({type:'market',side:'buy',quantity:1,maxSpend:500000,requestId:'coin'}).status,'filled');
	assert.equal(g.marginBuy(0,1,'early').status,'rejected');
	advance(g,10);
	assert.equal(g.marginBuy(0,1,'m').status,'filled');
	assert.equal(g.risk().due,3);
	advance(g,49);
	assert.equal(g.risk().interest,0);
	g.step();
	assert.equal(g.risk().interest,Math.ceil(g.risk().principal*.001));
	advance(g,50);
	assert.equal(g.risk().debt,0);
});

test('one season ends with reservations released and positions frozen',()=>{
	const game=createSessionGame(42,short,1);
	const sim=game.instruments[0].sim;
	sim.order(limit('rest','buy',1));
	advance(game,50);
	assert.equal(game.snapshot().day,509);
	assert.equal(game.snapshot().finished,true);
	assert.equal(sim.summary().position.reservedCash,0);
	assert.equal(sim.order(limit('more','buy',1)).status,'rejected');
	const snapshot=sim.snapshot();
	game.step();
	assert.deepEqual(sim.snapshot(),snapshot);
});

test('thin stocks can stay idle with live quotes, activity varies across instruments',()=>{
	const game=createSessionGame(42,durations);
	const thin=game.instruments.find(i=>i.id==='miles').sim;
	const liquid=game.instruments.find(i=>i.id==='core').sim;
	advance(game,150);
	let idle=0,changes=0;
	for(let i=0;i<1199;i++){
		const v=liquid.summary().volume;
		game.step();
		if(liquid.summary().volume>v) changes++;
		idle=Math.max(idle,thin.summary().elapsedTicks);
	}
	assert.ok(idle>50);
	assert.ok(changes>300);
	assert.ok(thin.snapshot().candles.some(c=>c.volume===0 && c.open===c.close));
	assert.ok(thin.snapshot('월').candles.length>=12);
	assert.equal(thin.snapshot('반기').candles.length,3);
	assert.ok(thin.snapshot('틱').candles.every(c=>c.volume>0));
});

test('initial charts span one to three years without adding live volume',()=>{
	const g=createSessionGame(42);
	const lengths=new Set();
	for(const {sim} of g.instruments) {
		const months=sim.snapshot('월').candles;
		lengths.add(months.length);
		assert.equal(sim.summary().volume,0);
		for(const period of ['연','반기']) {
			const bars=sim.snapshot(period).candles;
			const total=rows=>rows.reduce((sum,b)=>sum+b.volume,0);
			assert.equal(total(bars),total(months));
			assert.equal(bars.at(-1).close,months.at(-1).close);
		}
		const days=sim.snapshot('일').candles;
		assert.deepEqual(sim.snapshot().candles,days);
		assert.ok(days.length===240);
		assert.ok(days.every((bar,i)=>!i || bar.start===days[i-1].start+1));
	}
	assert.deepEqual(lengths,new Set([12,24,36]));
});


test('daily moving averages use closes including the live bar and retained scroll history',()=>{
	const h=new History();
	for(let d=1;d<=300;d++){
		h.advance(d*5,d,d-1);
		h.trade(999,3);
		h.trade(d,1);
		if(d===5) assert.deepEqual(h.read('일').at(-1).averages,[3,null,null]);
	}
	const bars=h.read('일');
	assert.equal(bars.length,240);
	assert.deepEqual(bars[0].averages,[59,51.5,36.5]);
	assert.deepEqual(bars.at(-1).averages,[298,290.5,275.5]);
	assert.equal(bars.at(-1).volume,4);
	h.trade(400,1);
	assert.deepEqual(h.read('일').at(-1).averages,[318,295.5,277.5]);
});

test('seasons start in March, June, September and December across year boundaries',()=>{
	const game=createSessionGame(42,short);
	for(const [i,season] of ['봄','여름','가을','겨울','봄'].entries()){
		assert.equal(game.snapshot().season,season);
		assert.equal(game.snapshot().day,420+90*i);
		advance(game,50);
	}
});

test('claim requires cash and no outstanding orders or investments',()=>{
	const initial=defaults.playerCash;
	try {
		defaults.playerCash=101_000_000;
		const g=createSessionGame(42,short);
		const sim=g.instruments[0].sim;
		sim.order(limit('bid','buy',50000));
		assert.equal(g.claim(),false);
		advance(g,10);
		assert.equal(sim.summary().position.shares,1);
		assert.equal(g.claim(),false);
		sim.order({type:'market',side:'sell',quantity:1,requestId:'exit'});
		assert.equal(g.claim(),true);
		assert.equal(g.snapshot().won,true);
		assert.equal(g.snapshot().finished,true);
	} finally {
		defaults.playerCash=initial;
	}
});

test('preview history is independent of clock settings and ends at the opening reference',()=>{
	const standard=createSessionGame(42);
	const custom=createSessionGame(42,short,1);
	for(const [i,{opening,sim}] of standard.instruments.entries()){
		const bars=sim.snapshot('일').candles.slice(-45);
		assert.equal(bars.at(-1).start,standard.snapshot().day-1);
		assert.equal(bars.at(-1).close,opening);
		assert.deepEqual(bars,custom.instruments[i].sim.snapshot('일').candles.slice(-45));
		assert.ok(bars.every(b=>b.averages.every(Number.isFinite)));
		if(i===1)assert.ok(bars.filter(b=>b.open!==b.close).length>20);
	}
});

test('pre-open market buys reserve only their estimate and rejected orders leave cash unchanged',()=>{
	const g=createSessionGame(42,short);
	const sim=g.instruments[1].sim;
	const other=g.instruments[0].sim;
	const price=sim.snapshot().closePrice;
	const buy={type:'market',side:'buy',quantity:1,maxSpend:5_000_000,requestId:'one'};
	const order=sim.order(buy);
	assert.equal(other.snapshot().player.reservedCash,price);
	for(const quantity of [0,999999]){
		const result=other.order({...buy,quantity,maxSpend:5_000_000-price,requestId:'bad'+quantity});
		assert.equal(result.status,'rejected');
		assert.equal(sim.snapshot().player.reservedCash,price);
	}
	sim.order({type:'cancel',orderId:order.orderId,requestId:'cancel'});
	assert.equal(other.snapshot().player.reservedCash,0);
});

test('opening market buys share only unreserved cash when the price rises',()=>{
	const x=new Exchange({player:{cash:250,shares:0},retail:{cash:0,shares:10}});
	x.dispatchAgent('retail',limit('ask','sell',120,5),true);
	for(const maxSpend of [250,150]){
		x.dispatch('player',{requestId:String(maxSpend),type:'market',side:'buy',quantity:1,maxSpend},true,true,100);
	}
	x.dispatch('player',limit('other','buy',30),true,true);
	assert.deepEqual(x.indicative(100),{price:120,volume:1});
	x.clearAuction(100);
	assert.equal(x.account('player').shares,1);
	assert.equal(x.account('player').cash,130);
	assert.equal(x.account('player').reservedCash,30);
});

test('chart dates use trade days for ticks and calendar boundaries for grouped candles',()=>{
	const history=new History();
	for(const day of [418,421]){
		history.advance(1,day,null);
		history.trade(100,1);
	}
	assert.deepEqual(history.read('틱').map(bar=>bar.day),[418,421]);
	assert.deepEqual(history.read('월').map(bar=>bar.day),[390,420]);
	for(const period of ['반기','연'])assert.equal(history.read(period)[0].day,360);
});
