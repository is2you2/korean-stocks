import { createSessionGame } from '../src/lib/engine/sessions.ts';
import { performance } from 'node:perf_hooks';

const start = performance.now();
const game = createSessionGame(42);
const startup = performance.now()-start;
const times = [];
for(let i=0;i<3600;i++){
	const t=performance.now();
	game.step();
	const state=game.snapshot();
	game.instruments.forEach(item=>item.sim.summary());
	game.instruments[0].sim.snapshot();
	game.risk();
	if(state.open) times.push(performance.now()-t);
}
times.sort((a,b)=>a-b);
console.log({instruments:game.instruments.length,startupMs:startup,openTicks:times.length,
	p50:times[Math.floor(times.length*.5)],p95:times[Math.floor(times.length*.95)],max:times.at(-1)});
