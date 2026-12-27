// Pure host simulation and JSON serialization. Excludes RTC, signaling and rendering.
import {createSessionGame} from '../src/lib/engine/sessions.ts';
import {capture,diff} from '../src/lib/multi/protocol.ts';
for(const count of [4,16]){
	const game=createSessionGame(42);
	const peers=Array.from({length:count-1},(_,i)=>{
		const owner='guest-'+i;
		game.join(owner);
		game.instruments[i].sim.order({requestId:'buy',type:'market',side:'buy',quantity:1,maxSpend:5000000},{},owner);
		return {owner,view:{index:i,period:'일'},last:undefined};
	});
	const times=[];
	let bytes=0,initial=0,ranks=[];
	for(let tick=0;tick<1350;tick++){
		const before=performance.now();
		game.step();
		if(tick%5===0)ranks=game.ranking().map(({owner,score})=>({name:owner,score,winner:false}));
		if(tick%2===0){
			for(const p of peers){
				const current=capture(game,p.owner,p.view,ranks,p.last);
				const size=Buffer.byteLength(JSON.stringify({type:'state',patch:diff(current,p.last)}));
				if(tick===0)initial+=size;
				else bytes+=size;
				p.last=current;
			}
		}
		times.push(performance.now()-before);
	}
	times.sort((a,b)=>a-b);
	console.log({players:count,p95TickMs:times[Math.floor(times.length*.95)].toFixed(2),
		firstKiBPerGuest:(initial/peers.length/1024).toFixed(1),hostKbps:(bytes*8/270/1000).toFixed(1)});
}
