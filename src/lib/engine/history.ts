export const periods = ['틱','일','월','반기','연'] as const;
export type Period = typeof periods[number];
export type Candle = { start:number; day:number; open:number; high:number; low:number; close:number; volume:number };

export const windows = [5,20,50] as const;
const limit = 240;
const capacity = limit + Math.max(...windows) - 1;

export class History {
	private data = new Map<Period,Candle[]>();
	private sequence = 0;
	private day = 0;
	constructor() {
		for (const p of periods) this.data.set(p,[]);
	}

	private add(period:Period,start:number,price:number,quantity:number) {
		const rows=this.data.get(period)!;
		const last=rows.at(-1);
		if (!last || last.start!==start) {
			const day=period==='틱'?this.day:start*({일:1,월:30,반기:180,연:360}[period]);
			rows.push({start,day,open:price,high:price,low:price,close:price,volume:quantity});
			if (rows.length>capacity) rows.shift();
		} else if (quantity) {
			if (!last.volume) last.open=last.high=last.low=price;
			last.high=Math.max(last.high,price);
			last.low=Math.min(last.low,price);
			last.close=price;
			last.volume+=quantity;
		}
	}

	private aggregate(price:number,quantity:number) {
		this.add('일',this.day,price,quantity);
		this.add('월',Math.floor(this.day/30),price,quantity);
		this.add('반기',Math.floor(this.day/180),price,quantity);
		this.add('연',Math.floor(this.day/360),price,quantity);
	}

	advance(_tick:number,day:number,previous:number|null) {
		// Short custom sessions can advance several calendar days in a tick.
		if (previous!==null) {
			for(let d=this.day+1;d<day;d++) this.add('일',d,previous,0);
		}
		this.day=day;
		if (previous!==null) this.aggregate(previous,0);
	}

	trade(price:number,quantity:number) {
		this.add('틱',++this.sequence,price,quantity);
		this.aggregate(price,quantity);
	}

	read(period:Period) {
		const rows=this.data.get(period)!;
		// Retain the preceding 49 closes for averages at the left scroll boundary.
		const sums=[0];
		for(const bar of rows) sums.push(sums[sums.length-1]+bar.close);
		const offset=Math.max(0,rows.length-limit);
		return rows.slice(offset).map((bar,i)=>{
			const end=offset+i+1;
			const averages=windows.map(n=>end<n ? null : (sums[end]-sums[end-n])/n);
			return {...bar,averages};
		});
	}
}
