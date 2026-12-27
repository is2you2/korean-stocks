import type { Side } from './exchange.ts';

const hz=5;
export const sidecarRules = {
	window:10*hz, percent:6, minTicks:5, volumeFactor:3,
	days:30, regularDays:85, cooldownDays:10, maxPerSession:1,
	cautionPercent:4, viPercent:5, warningPercent:8, riskPercent:12, haltPercent:15,
	caution:30*hz, warning:60*hz, vi:15*hz, halt:25*hz
};

type Sample={tick:number;price:number;volume:number};

export class Sidecar {
	private prices:Sample[]=[];
	private pausedTicks=0;
	private normalVolume=0;
	private fresh=0;
	private count=0;
	private nextAllowed=0;
	private cooldown=0;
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

	reset(start=0, regularTicks=240*hz, live=false,volumePerTick=0){
		this.prices=[];
		this.normalVolume=volumePerTick*sidecarRules.window;
		this.fresh=start;
		this.pausedTicks=this.count=this.nextAllowed=0;
		this.until=this.caution=this.warning=this.pauseUntil=0;
		this.risk=false;
		this.close=live?start+regularTicks:Infinity;
		this.duration=Math.ceil(regularTicks*sidecarRules.days/sidecarRules.regularDays);
		this.cooldown=Math.ceil(regularTicks*sidecarRules.cooldownDays/sidecarRules.regularDays);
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

	observe(tick:number,price:number,volume:number){
		const r=sidecarRules;
		if(tick<this.pauseUntil || tick>=this.close)return;
		// Freeze the sidecar observation clock during a call auction or halt.
		const now=tick-this.pausedTicks;
		const from=now-r.window;
		while(this.prices.length && this.prices[0].tick<from)this.prices.shift();
		const last=this.prices.at(-1);
		if(last?.tick===now){
			last.price=price;
			last.volume+=volume;
		}else this.prices.push({tick:now,price,volume});

		let recent=0,ticks=0,freshTicks=0,delta=0,freshDelta=0;
		for(const sample of this.prices){
			ticks++;
			recent+=sample.volume;
			const move=(price-sample.price)*100/sample.price;
			if(Math.abs(move)>Math.abs(delta))delta=move;
			if(sample.tick>=this.fresh){
				freshTicks++;
				if(Math.abs(move)>Math.abs(freshDelta))freshDelta=move;
			}
		}
		const surge=recent>=Math.max(r.minTicks,this.normalVolume)*r.volumeFactor;
		if(this.count<r.maxPerSession && tick>=this.nextAllowed && ticks>=r.minTicks &&
			Math.abs(delta)>=r.percent && surge){
			this.side=delta>0?'buy':'sell';
			this.until=Math.min(this.close,tick+this.duration);
			this.nextAllowed=this.until+this.cooldown;
			this.count++;
		}
		// Other controls need fresh trades after a reopening, avoiding a repeat VI.
		if(freshTicks<3)return;
		const change=Math.abs(freshDelta);
		if(change>=r.cautionPercent && tick>=this.caution)this.caution=tick+r.caution;
		if(change>=r.warningPercent)this.warning=tick+r.warning;
		if(change>=r.riskPercent)this.risk=true;
		if(change>=r.viPercent){
			const halt=change>=r.haltPercent;
			this.mode=halt?'거래정지':'VI';
			this.pauseUntil=Math.min(this.close,tick+(halt?r.halt:r.vi));
			this.pausedTicks+=this.pauseUntil-tick-1;
			this.fresh=now+1;
		}
	}
}
