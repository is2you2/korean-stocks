// Observation only: no access to participants, signals, future reports or seeds.
export type TapeRow={id:string;name:string;price:number;volume:number;halt?:string};
type Observation={price:number;volume:number;baseline:number;last:number;halt?:string};
export class MarketNews {
	private previous=new Map<string,Observation>();
	private sample=0;
	private last=-10;
	articles:{headline:string;kind:string;day:number;targets:string[];strength?:undefined;confidence?:undefined}[]=[];
	reset(){this.previous.clear()}
	observe(day:number,rows:TapeRow[]){
		this.sample++;
		let best=0;
		let story;
		for(const r of rows){
			const prev=this.previous.get(r.id);
			const volume=r.volume-(prev?.volume??0);
			const baseline=prev?.baseline??Math.max(1,volume);
			const next={price:r.price,volume:r.volume,baseline:baseline*.84+volume*.16,last:prev?.last??-100,halt:r.halt};
			this.previous.set(r.id,next);
			if(!prev || this.sample-prev.last<12 || this.sample-this.last<3)continue;
			const change=100*(r.price/prev.price-1);
			const multiple=volume/Math.max(1,baseline);
			const halt=r.halt && r.halt!==prev.halt;
			const spike=Math.abs(change)>=2;
			const surge=volume>=150 && multiple>=4;
			if(!halt&&!spike&&!surge)continue;
			const score=halt?10:spike?Math.abs(change)+2:Math.min(4,multiple/3);
			if(score<=best)continue;
			best=score;
			const detail=halt?(r.halt==='buy'?'매수':'매도')+' 사이드카 발동'
				:spike?'최근 5초간 '+Math.abs(change).toFixed(1)+'% '+(change>0?'급등':'급락')
				:'최근 5초 거래량 '+volume.toLocaleString('ko-KR')+'주, 직전 평균의 '+multiple.toFixed(1)+'배';
			story={day,kind:'시황',targets:[r.id],headline:r.name+', '+detail};
		}
		if(story){
			this.last=this.sample;
			this.previous.get(story.targets[0])!.last=this.sample;
			this.articles.unshift(story);
			this.articles.length=Math.min(60,this.articles.length);
		}
	}
}
