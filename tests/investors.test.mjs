import test from 'node:test';
import assert from 'node:assert/strict';
import {createSessionGame} from '../src/lib/engine/sessions.ts';
import {MarketNews} from '../src/lib/engine/tape.ts';
import {createFunds} from '../src/lib/engine/funds.ts';
import {Exchange} from '../src/lib/engine/exchange.ts';

test('news uses public tape only, has a cooldown and distinguishes volume and direction',()=>{
	const tape=new MarketNews();
	function add(price,volume,halt){
		tape.observe(42,[{id:'a',name:'테스트',price,volume,halt}]);
	}
	add(1000,5);
	add(1030,10);
	assert.match(tape.articles[0].headline,/급등/);
	add(970,20);
	assert.equal(tape.articles.length,1);
	for(let i=0;i<12;i++)add(970,20);
	add(970,1000);
	assert.match(tape.articles[0].headline,/거래량/);
	tape.reset();
	add(970,0);
	for(let i=0;i<3;i++)add(970,0);
	add(930,10);
	assert.match(tape.articles[0].headline,/급락/);
	assert.deepEqual(tape.articles[0].targets,['a']);
});

test('no fund identities during play, seeded replay and actual fills in final report',()=>{
	function run(){
		const g=createSessionGame(42,{장전:2,장중:60,시간외:1,장후:1},1);
		const first=g.instruments[0].sim.snapshot();
		assert.ok(new Set([...first.bids,...first.asks].map(l=>l.quantity)).size>3);
		let publicNews=false;
		for(let i=0;i<320;i++){
			const state=g.snapshot();
			assert.equal(state.report,null);
			if(i%25===0)assert.doesNotMatch(JSON.stringify(state),/작전 세력|대형 기관/);
			publicNews ||= state.news.some(n=>n.kind==='시황');
			g.step();
		}
		const {report}=g.snapshot();
		assert.ok(publicNews);
		assert.ok(report.length>=4 && report.length<=6);
		for(const fund of report){
			assert.ok(fund.trades>0 && fund.fills.length<=80);
			for(const fill of fund.fills){
				const stock=g.instruments.find(s=>s.name===fill.name);
				const bar=stock.sim.snapshot('일').candles.find(c=>c.start===fill.day);
				assert.ok(bar.low<=fill.price && bar.high>=fill.price && bar.volume>=fill.quantity);
			}
		}
		return report;
	}
	assert.deepEqual(run(),run());
});

test('leveraged fund losses survive forced liquidation, insolvent accounts never trade again',()=>{
	// Controlled shock with real order matching, collapsing bids after purchases.
	const x=new Exchange({retail:{cash:100000000,shares:100000},maker:{cash:100000000,shares:100000}});
	let price=10000;
	const sim={
		regulation:{creditBlocked:false},
		registerFund:(id,w,c)=>x.register(id,w,c),
		fundBalance:id=>x.balance(id),
		summary:()=>({price}),
		indicators:()=>({ask:price,bid:price,turnover:100,volatility:0,imbalance:0,pressure:0,bids:5000,asks:5000}),
		fundTrade:(id,side,quantity)=>x.dispatchAgent(id,{type:'market',requestId:'i',side,quantity,maxSpend:x.balance(id).cash}).trades
	};
	const funds=createFunds([{sim,name:'위기',opening:price,coin:false}],42);
	x.dispatchAgent('maker',{type:'limit',side:'sell',requestId:'a',quantity:5000,limitPrice:price});
	for(let i=0;i<35;i++)funds.step(i,1);
	assert.ok(funds.report().some(f=>f.debt>0));
	price=10;
	x.dispatchAgent('maker',{type:'limit',side:'buy',requestId:'b',quantity:5000,limitPrice:price});
	for(let i=0;i<10;i++)funds.step(36+i,3);
	const failed=funds.report().filter(f=>f.status==='파산');
	assert.ok(failed.length>0);
	for(const f of failed)assert.ok(f.liquidations && f.debt>0 && f.equity<0);
	for(let i=0;i<150;i++)funds.step(46+i,4);
	for(const f of failed)assert.deepEqual(funds.report().find(item=>item.name===f.name),f);
});
