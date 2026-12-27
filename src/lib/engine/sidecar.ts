import type { Side } from './exchange.ts';

const hz=5;
export const sidecarRules = {
	window:10*hz, percent:3, days:30, regularDays:85,
	viPercent:5, warningPercent:7, riskPercent:10, haltPercent:13,
	caution:30*hz, warning:60*hz, vi:15*hz, halt:25*hz
};

export class Sidecar {
	private prices:{tick:number;price:number}[]=[];
	private until=0;
	private side:Side='buy';
	private caution=0;
	private warning=0;
	private risk=false;
	private pauseUntil=0;
	private mode:'VI'|'거래정지'='VI';
	private close=Infinity;
	private duration=0;

	constructor(){this.reset()}

	reset(start=0, regularTicks=240*hz, live=false){
		this.prices=[];
		this.until=this.caution=this.warning=this.pauseUntil=0;
		this.risk=false;
		this.close=live?start+regularTicks:Infinity;
		this.duration=Math.ceil(regularTicks*sidecarRules.days/sidecarRules.regularDays);
	}

	at(tick:number){
		return tick<this.until ? {side:this.side,remaining:Math.ceil((this.until-tick)/hz)} : null;
	}

	status(tick:number){
		const level=this.risk?'투자위험':tick<this.warning?'투자경고':tick<this.caution?'투자주의':null;
		const remaining=(until:number)=>Math.max(0,Math.ceil((Math.min(this.close,until)-tick)/hz));
		return {level,creditBlocked:this.risk || tick<this.warning,
			seconds:remaining(this.risk?this.close:Math.max(this.warning,this.caution)),
			mode:tick<this.pauseUntil?this.mode:null, pauseSeconds:remaining(this.pauseUntil)};
	}

	observe(tick:number,price:number){
		const r=sidecarRules;
		if(tick<this.pauseUntil || tick>=this.close)return;
		while(this.prices.length && this.prices[0].tick<tick-r.window) this.prices.shift();
		if(this.prices.at(-1)?.tick===tick) this.prices.pop();
		this.prices.push({tick,price});
		if(this.prices.length<3) return;
		let delta=0;
		for(const sample of this.prices){
			const move=(price-sample.price)*100/sample.price;
			if(Math.abs(move)>Math.abs(delta))delta=move;
		}
		const change=Math.abs(delta);
		if(change<r.percent)return;
		if(tick>=this.until){
			this.side=delta>0?'buy':'sell';
			this.until=Math.min(this.close,tick+this.duration);
			this.caution=tick+r.caution;
		}
		// Continue monitoring both directions during a sidecar.
		if(change>=r.warningPercent)this.warning=tick+r.warning;
		if(change>=r.riskPercent)this.risk=true;
		if(change>=r.viPercent){
			const halt=change>=r.haltPercent;
			this.mode=halt?'거래정지':'VI';
			this.pauseUntil=Math.min(this.close,tick+(halt?r.halt:r.vi));
			this.prices=[];
		}
	}
}
