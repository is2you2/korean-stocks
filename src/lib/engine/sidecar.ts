import type { Side } from './exchange.ts';

// Game rules at five ticks per second. Use one closing sample per active tick.
export const sidecarRules = { window:50, percent:3, duration:25 };

export class Sidecar {
	private prices:{tick:number;price:number}[]=[];
	private until=0;
	private side:Side='buy';

	reset(){
		this.prices=[];
		this.until=0;
	}

	at(tick:number){
		return tick<this.until ? {side:this.side,remaining:Math.ceil((this.until-tick)/5)} : null;
	}

	observe(tick:number,price:number){
		if(tick<this.until) return;
		const {window,percent,duration}=sidecarRules;
		while(this.prices.length && this.prices[0].tick<tick-window) this.prices.shift();
		if(this.prices.at(-1)?.tick===tick) this.prices.pop();
		this.prices.push({tick,price});
		if(this.prices.length<3) return;
		for(const sample of this.prices){
			const delta=price-sample.price;
			if(Math.abs(delta)*100<sample.price*percent) continue;
			this.side=delta>0?'buy':'sell';
			this.until=tick+duration;
			this.prices=[];
			break;
		}
	}
}
