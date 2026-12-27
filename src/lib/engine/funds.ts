import type { createMarket } from './market.ts';
import { stream } from './random.ts';
import { rules } from './risk.ts';

type Stock=ReturnType<typeof createMarket>[number];
type Plan={stock:Stock; target:number; start:number; deadline:number; exit:number; basis:number; selling:boolean};
type Fill={day:number; name:string; side:string; quantity:number; price:number};

// Independent portfolios hold at most one company at a time. Changing targets
// requires disposing of the old position through actual bids first.
class Fund {
	readonly wallet={cash:0,reservedCash:0};
	readonly id:string;
	readonly initial:number;
	private random:()=>number;
	private aggressive:boolean;
	private appetite:number;
	private fatigue=0;
	private next:number;
	private plan?:Plan;
	private debt=0;
	private due=0;
	private charged=0;
	private forced=false;
	private frozenThrough=0;
	private retired='';
	private fills:Fill[]=[];
	private turnover=0;
	private trades=0;
	private liquidations=0;

	constructor(stocks:Stock[],seed:number,index:number){
		this.random=stream(seed,3201+index);
		this.aggressive=index>=2;
		this.id=this.aggressive?'작전 세력 '+(index-1):'대형 기관 '+(index+1);
		this.appetite=(this.aggressive ? .65:.18)+this.random()*.32;
		this.next=1+Math.floor(this.random()*30);
		const allocation=(this.aggressive?18:34)*(.55+this.random()*.9);
		for(const stock of stocks){
			stock.sim.registerFund(this.id,this.wallet,Math.floor(stock.opening*allocation));
		}
		this.initial=this.wallet.cash;
	}
	private choose(stocks:Stock[],tick:number){
		const r=this.random;
		let best=-Infinity, target=stocks[0];
		for(const stock of stocks){
			const m=stock.sim.indicators();
			if(!m.ask || !m.bid)continue;
			const momentum=stock.sim.summary().price/stock.opening-1;
			const score=this.aggressive
				? m.pressure*.2+m.imbalance*.16+momentum*4+m.volatility*30
				: -momentum*5+Math.min(.3,m.turnover/2000)-m.volatility*20;
			const rank=score+r()*(1.4-this.appetite*.5+this.fatigue);
			if(rank>best){best=rank;target=stock}
		}
		if(best===-Infinity)return;
		const basis=target.sim.summary().price;
		const duration=40+Math.floor(r()*(this.aggressive?150:340));
		const budget=this.wallet.cash*(.35+this.appetite*r()*1.5)/(1+this.fatigue);
		this.plan={stock:target,start:tick,deadline:tick+duration,exit:tick+duration+30+Math.floor(r()*250),
			basis,target:Math.max(1,Math.floor(budget/basis)),selling:false};
	}
	step(stocks:Stock[],tick:number,day:number,season:number,lender:{cash:number}){
		if(this.retired)return;
		if(!this.plan){
			if(tick<this.next)return;
			this.next=tick+25;
			this.choose(stocks,tick);
			if(!this.plan)return;
		}
		const plan=this.plan;
		const {sim,name}=plan.stock;
		const shares=sim.fundBalance(this.id).shares;
		const price=sim.summary().price;
		if(this.debt && season>this.charged){
			this.debt+=Math.ceil(this.debt*rules.dailyBps/10000);
			this.charged=season;
		}
		if(this.debt && !this.forced && (season>=this.due ||
			(this.wallet.cash+shares*price)*100<this.debt*rules.minimumRatio)){
			this.forced=true;
			this.frozenThrough=season+1;
			this.liquidations++;
		}
		if(tick<this.next && !this.forced)return;
		const r=this.random;
		this.next=tick+5+Math.floor(r()*(this.aggressive?12:21));
		const m=sim.indicators();
		const change=price/plan.basis-1;
		if(this.forced || tick>=plan.exit || change<-.03-this.appetite*.06 ||
			change>.04+this.appetite*.1 || (tick>plan.deadline && m.pressure<-.25)) plan.selling=true;
		const sell=plan.selling;
		if(!sell && (tick>=plan.deadline || shares>=plan.target))return;
		// A speculative plan reassesses public demand after entry. No private
		// journal, future headlines or privileged matching rules are available.
		if(this.aggressive && !sell && tick>plan.start+15 && m.pressure<-.45 && change<0){
			plan.selling=true;
			return;
		}
		const depth=sell?m.bids:m.asks;
		const urgency=this.forced?1:Math.min(.86,.12+this.appetite*r()*.65+Math.max(0,-change));
		const amount=Math.min(sell?shares:plan.target-shares,Math.max(1,Math.floor(depth*urgency)));
		// Credit is drawn only on actual purchases and repaid from sales.
		const before=this.wallet.cash;
		const credit=sell || season<=this.frozenThrough || sim.regulation.creditBlocked || this.appetite<.55 ? 0 : Math.max(0,Math.min(before,lender.cash,
			Math.floor(before+shares*price-2*this.debt)));
		this.wallet.cash+=credit;
		const trades=amount?sim.fundTrade(this.id,sell?'sell':'buy',amount,this.forced):[];
		const borrowed=sell?0:Math.min(credit,Math.floor((before+credit-this.wallet.cash)/2));
		this.wallet.cash-=credit-borrowed;
		lender.cash-=borrowed;
		if(borrowed && !this.debt){
			this.charged=season;
			this.due=season+rules.term;
		}
		this.debt+=borrowed;
		if(sell){
			const paid=Math.min(this.debt,this.wallet.cash);
			this.debt-=paid;
			this.wallet.cash-=paid;
			lender.cash+=paid;
		}
		for(const t of trades){
			this.trades++;
			this.turnover+=t.quantity*t.price;
			this.fills.push({day,name,side:this.forced?'반대매매':sell?'매도':'매수',quantity:t.quantity,price:t.price});
			if(this.fills.length>80)this.fills.shift();
		}
		if(sell && !sim.fundBalance(this.id).shares){
			this.fatigue=Math.min(.8,this.fatigue*.6+Math.max(0,-change)*3);
			this.plan=undefined;
			this.forced=false;
			this.next=tick+25+Math.floor(r()*90+this.fatigue*100);
			if(this.debt)this.retired='파산';
			else if(this.wallet.cash<this.initial*.1)this.retired='활동 중단';
		}
	}
	report(){
		const sim=this.plan?.stock.sim;
		const value=sim?sim.fundBalance(this.id).shares*sim.summary().price:0;
		return {name:this.id,initial:this.initial,equity:this.wallet.cash+value-this.debt,debt:this.debt,
			status:this.retired||(this.forced?'반대매매':this.plan?'활동':'휴식'),turnover:this.turnover,
			trades:this.trades,liquidations:this.liquidations,fills:this.fills.slice().reverse()};
	}
}

export function createFunds(instruments:Stock[],seed:number){
	const stocks=instruments.filter(s=>!s.coin);
	const count=4+Math.floor(stream(seed,3200)()*3);
	const funds=Array.from({length:count},(_,i)=>new Fund(stocks,seed,i));
	const lender={cash:rules.lenderCash};
	let tick=0;
	return {
		step(day:number,season:number){
			tick++;
			// Rotate initiative, retaining deterministic time priority.
			for(let i=0;i<count;i++)funds[(tick+i)%count].step(stocks,tick,day,season,lender);
		},
		report:()=>funds.map(f=>f.report()),
		reserve:()=>lender.cash
	};
}
