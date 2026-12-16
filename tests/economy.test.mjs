import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Economy, createGame, ticksPerDay, dateLabel } from '../src/lib/engine/economy.ts';
import { Simulation } from '../src/lib/engine/simulation.ts';

function advance(economy, days) {
	for(let i=0;i<days;i++) economy.advanceDay();
}

test('unpublished developments do not leak, mistaken demand expires on correction',()=>{
	const e = new Economy(5);
	const moon = e.view('moon');
	const profit = e.view('hanbit').profit;
	e.advanceDay();
	assert.equal(e.snapshot().news.length,0);
	assert.equal(e.view('hanbit').profit,profit);
	e.advanceDay();
	assert.ok(e.view('hanbit').profit>profit);
	assert.deepEqual(e.snapshot().news[0].targets,['hanbit']);
	assert.equal(e.view('moon').profit,moon.profit);
	assert.ok(e.view('moon').sentiment>0);
	advance(e,3);
	assert.equal(e.view('moon').sentiment,0);
	assert.equal(e.snapshot().news[0].kind,'정정');
});

test('seasonal sales, report dates and contract decisions follow the game calendar',()=>{
	const e = new Economy();
	const winter = e.view('snow').revenue;
	const review = e.view('wave').review;
	advance(e,review);
	assert.equal(e.snapshot().news[0].kind,'계약');
	assert.equal(e.view('wave').review,review+180);
	advance(e,3);
	assert.ok(e.view('hanbit').lastProfit>0);
	assert.equal(e.view('hanbit').report,105);
	advance(e,165);
	assert.ok(e.view('snow').revenue>winter);
	assert.equal(dateLabel(360),'2년 1월 1일');
});

test('public forecast and sentiment change executed orders, never invent volume',()=>{
	const normal=new Simulation();
	const news=new Simulation();
	let different=false;
	for(let i=0;i<60;i++){
		const before=news.snapshot();
		normal.step();
		news.step({outlook:.08,sentiment:.25});
		const after=news.snapshot();
		const price=after.lastPrice;
		assert.ok([...after.bids,...after.asks].some(level=>level.price===price && level.quantity<20));
		const volume = snap=>snap.candles.reduce((sum,c)=>sum+c.volume,0);
		assert.ok(volume(after)>volume(before));
		if(price!==normal.snapshot().lastPrice) different=true;
	}
	assert.ok(different);
});

test('seeded game replays the same calendar and order books after warmup',()=>{
	const a=createGame(), b=createGame();
	for(let i=0;i<ticksPerDay*8;i++){a.step();b.step();}
	assert.equal(a.snapshot().day,16);
	assert.deepEqual(a.snapshot(),b.snapshot());
	assert.equal('sentiment' in a.snapshot().companies[0],false);
	assert.deepEqual(a.instruments.map(x=>x.sim.snapshot()),b.instruments.map(x=>x.sim.snapshot()));
});

for (const seed of [1,42,2026]) test('one year of liquidity and bounded history, seed '+seed,()=>{
	const game=createGame(seed);
	for(let i=0;i<360*ticksPerDay;i++){
		game.step();
		if(i%750===0) for(const {name,sim} of game.instruments){
			const s=sim.snapshot();
			assert.ok(s.asks.length && s.bids.length && s.lastPrice>0,name);
			assert.ok(s.candles.length<=240);
		}
	}
	assert.equal(game.snapshot().news.length,60);
});

test('seeds vary news severity, timing, initial order flow and follow-up stories',()=>{
	const a=createGame(5), b=createGame(42), c=createGame(19);
	const first = game=>game.snapshot().news.at(-1);
	assert.equal(first(a).headline,first(b).headline);
	assert.notEqual(first(a).strength,first(b).strength);
	assert.notEqual(first(a).confidence,first(b).confidence);
	assert.ok(b.snapshot().news.some(e=>e.kind==='후속' && e.targets.includes('core')));
	assert.ok(!a.snapshot().news.some(e=>e.kind==='후속'));
	assert.notDeepEqual(a.instruments[0].sim.snapshot().candles,b.instruments[0].sim.snapshot().candles);
	assert.ok(c.snapshot().news.some(e=>e.kind==='속보' && e.day===6));
	assert.notEqual(first(createGame(1)).headline,first(a).headline);
});

test('expectations precede results, then expire without leaking the result',()=>{
	const game = createGame(5);
	const before = game.snapshot().companies[0];
	assert.notEqual(before.expectation,0);
	assert.equal(before.lastProfit,undefined);
	for(const key of ['attention','pressure','outlook','sentiment']) assert.ok(!(key in before));
	for(let i=0;i<7*ticksPerDay;i++) game.step();
	const after=game.snapshot().companies[0];
	assert.equal(after.expectation,0);
	assert.ok(after.lastProfit>0);
});

test('climate changes and event publication remains reproducible for a full year',()=>{
	const a=new Economy(101), b=new Economy(101), climates=new Set();
	for(let day=0;day<360;day++){
		a.advanceDay(); b.advanceDay();
		climates.add(a.snapshot().climate);
		assert.deepEqual(a.snapshot(),b.snapshot());
	}
	assert.ok(climates.size>=3);
});

test('above-forecast earnings allow both positive and negative two-day returns',()=>{
	// Track every first-quarter release, excluding windows with no stock trading.
	const directions = new Set();
	for (const seed of [1,5,42,2026]) {
		const game=createGame(seed);
		const pending=[];
		for(let i=0;i<85*ticksPerDay;i++){
			const before=game.snapshot();
			const prices=game.instruments.map(item=>item.sim.summary().price);
			game.step();
			const after=game.snapshot();
			if(after.day===before.day) continue;
			for (const [j,company] of before.companies.entries()) {
				if(company.report===after.day && after.companies[j].lastProfit>company.profit)
					pending.push({j,price:prices[j],day:after.day+2});
			}
			for(const item of pending.filter(x=>x.day===after.day)){
				const change=game.instruments[item.j].sim.summary().price-item.price;
				if(change) directions.add(Math.sign(change));
			}
		}
	}
	assert.ok(directions.has(1) && directions.has(-1));
});
