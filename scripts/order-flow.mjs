// Offline comparison only. Collect actual market-order fills in the harness
// without storing a second tape or revealing agent IDs in the running HTS.
import {createSessionGame} from '../src/lib/engine/sessions.ts';
import {nextPrice} from '../src/lib/engine/tick.ts';

const seeds=[1,42,2026,7,17,123,50,100,200,300];
const quantities=[];
let multi=0, flat=0, levels=0;
for(const seed of seeds){
	const game=createSessionGame(seed);
	for(const {sim,coin,depth} of game.instruments){
		if(coin)continue;
		const {bids,asks}=sim.snapshot();
		for(const level of [...bids.slice(0,5),...asks.slice(0,5)]){
			levels++;
			if(level.quantity===depth)flat++;
		}
		const x=sim.exchange;
		const dispatch=x.dispatchAgent.bind(x);
		x.dispatchAgent=(owner,command,auction)=>{
			const result=dispatch(owner,command,auction);
			if(command.type==='market' && result.trades.length){
				quantities.push(result.trades.reduce((n,t)=>n+t.quantity,0));
				if(result.trades.some(t=>t.price!==result.trades[0].price))multi++;
			}
			return result;
		};
	}
	for(let i=0;i<1349;i++)game.step();
}
quantities.sort((a,b)=>a-b);
console.log({flat,levels,orders:quantities.length,multi,median:quantities[quantities.length>>1],
	p95:quantities[Math.floor(quantities.length*.95)],largest:quantities.at(-1)});

// One share per stock. Mark outstanding inventory at the closing trade.
for(const distance of [3,6]){
	let bought=0,roundTrips=0,cost=0,net=0;
	for(const seed of seeds){
		const game=createSessionGame(seed);
		const stocks=game.instruments.filter(item=>!item.coin);
		for(let i=1;i<=1350;i++){
			game.step();
			if(i<150||i>=1350)continue;
			for(const {sim} of stocks){
				const {position,price}=sim.summary();
				if(position.orders.length||sim.orderHistory().some(o=>o.side==='sell'&&o.filled))continue;
				const selling=position.shares>0;
				let p=selling?position.averagePrice:price;
				for(let j=0;j<distance;j++)p=nextPrice(p,selling?1:-1);
				sim.order({requestId:String(i),side:selling?'sell':'buy',type:'limit',quantity:1,limitPrice:p});
			}
		}
		for(const {sim} of stocks){
			const [entry,exit]=sim.orderHistory().filter(o=>o.filled);
			if(!entry)continue;
			bought++;
			if(exit)roundTrips++;
			cost+=entry.value;
			net+=(exit?.value??sim.summary().price)-entry.value;
		}
	}
	console.log({distance,bought,roundTrips,net,cost,returnPct:100*net/cost});
}
