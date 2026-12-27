import { stream } from './random.ts';
import { nextPrice, tickSize } from './tick.ts';
import type { Exchange, Side, Trade } from './exchange.ts';

type Market = {depth:number; levels:number; spread:number; agentShares:number; reference:number; seed:number};
type Submit = (trades:readonly Trade[])=>boolean;
const total=(levels:{quantity:number}[])=>levels.slice(0,5).reduce((sum,l)=>sum+l.quantity,0);

export class Liquidity {
	private random:()=>number;
	private coin:boolean;
	private settings:Market;
	private expiry=new Map<number,number>();
	private cooldown=new Map<string,number>();
	private serial=0;
	private flow=0;
	private turnover=0;
	private volatility=0;
	private cancellations=0;
	private previous=0;
	private sampled=-1;
	private lastObservation=0;
	private nextExpiry=Infinity;
	private metrics={imbalance:0,pressure:0,volatility:0,bid:0,ask:0,bids:0,asks:0,cancellations:0,turnover:0};

	constructor(config:Market,coin:boolean){
		this.settings=config;
		this.coin=coin;
		this.random=stream(config.seed,701);
	}
	reset(){
		this.expiry.clear();
		this.nextExpiry=Infinity;
		this.cooldown.clear();
		this.flow=this.turnover=this.volatility=this.cancellations=this.previous=0;
		this.sampled=-1;
	}
	private move(price:number,direction:1|-1,n:number){
		for(let i=0;i<n;i++) price=this.coin?Math.max(1,price+direction):nextPrice(price,direction);
		return price;
	}
	observe(trades:readonly Trade[],auction=false){
		for(const t of trades){
			if(!auction) this.flow+=(t.buyOrderId>t.sellOrderId?1:-1)*t.quantity;
			this.turnover+=t.quantity;
			if(this.previous) this.volatility=.85*this.volatility+.15*Math.abs(t.price/this.previous-1);
			this.previous=t.price;
		}
	}
	// Freeze a single public observation for all decisions in this tick.
	read(x:Exchange,tick:number){
		if(this.sampled===tick) return this.metrics;
		this.sampled=tick;
		const {bids,asks}=x.quote();
		const b=total(bids),a=total(asks);
		const decay=.96**(tick-this.lastObservation);
		this.lastObservation=tick;
		this.metrics={imbalance:(b-a)/(b+a+1),pressure:this.flow/(this.turnover+1),
			bid:bids[0]?.price??0,ask:asks[0]?.price??0,bids:b,asks:a,
			volatility:this.volatility,cancellations:this.cancellations,turnover:this.turnover};
		this.turnover*=decay;
		this.flow*=decay;
		this.cancellations*=decay;
		return this.metrics;
	}

	private remember(id:number,due:number){
		this.expiry.set(id,due);
		this.nextExpiry=Math.min(this.nextExpiry,due);
	}
	needsQuotes(x:Exchange,tick:number){
		return !x.twoSided || tick>=this.nextExpiry;
	}

	maintain(x:Exchange,tick:number,price:number,attention:number,submit:Submit){
		const {spread,levels,depth,agentShares}=this.settings;
		const rng=this.random;
		const unit=this.coin?1:tickSize(price);
		const shock=attention>.55 || this.volatility>.003;
		const width=spread+(shock && rng()<.45?1:0);
		const maker=x.balance('maker');
		const skew=(maker.shares-agentShares)/(depth*250);
		const kept={buy:new Set<number>(),sell:new Set<number>()};
		this.nextExpiry=Infinity;
		for(const [id,due] of this.expiry){
			const order=x.resting(id);
			if(!order){this.expiry.delete(id);continue}
			const gap=(order.price-price)*(order.side==='buy'?-1:1)/unit;
			if(tick>=due || (order.owner==='maker' && (gap>levels+width+2 || gap<=0 || rng()<(shock ? .12:.025)))){
				this.cancellations+=order.remaining;
				x.dispatchAgent(order.owner,{type:'cancel',requestId:String(++this.serial),orderId:id});
				this.expiry.delete(id);
			}else{
				this.nextExpiry=Math.min(this.nextExpiry,due);
				if(order.owner==='maker')kept[order.side].add(order.price);
			}
		}
		for(const side of ['buy','sell'] as const){
			const dir=side==='buy'?-1:1;
			const have=kept[side];
			const target=have.size?Math.min(levels,have.size+1+Number(rng()<.35)):levels;
			const start=width+Number(dir*skew<-.8);
			for(let j=0;j<levels+2 && have.size<target;j++){
				const p=this.move(price,dir,start+j);
				if(have.has(p)||p===price)continue;
				const balance=x.balance('maker');
				const free=side==='buy'?Math.floor((balance.cash-balance.reservedCash)/p):balance.shares-balance.reservedShares;
				const round=p%(unit*10)===0;
				const scale=Math.min(12,Math.max(1.5,4*Math.sqrt(10000/p)));
				const size=depth*scale*(.18+1.9*rng()**2)*(round?1.8:1)*(rng()<.06?3:1);
				// Reduce exposure as inventory or free cash runs down.
				const quantity=Math.min(Math.ceil(free*.12),Math.max(1,Math.round(size)));
				if(!quantity)break;
				const receipt=x.dispatchAgent('maker',{type:'limit',requestId:String(++this.serial),side,quantity,limitPrice:p});
				if(receipt.status==='open'){
					this.remember(receipt.orderId!,tick+10+Math.floor(rng()*100));
					have.add(p);
				}
				if(receipt.trades.length && !submit(receipt.trades))return;
			}
		}
	}

	decide(x:Exchange,tick:number,owner:string,side:Side,price:number,conviction:number,attention:number){
		const random=this.random;
		const m=this.metrics;
		const slow=owner==='value'||owner==='long';
		if((this.cooldown.get(owner)??0)>tick) return;
		this.cooldown.set(owner,tick+1+Math.floor(random()*(slow?14:3)));
		const {depth}=this.settings;
		const balance=x.balance(owner);
		const cash=balance.cash-balance.reservedCash;
		const draw=random();
		const budget=(draw<.22?65000:draw<.62?450000:draw<.94?1550000:6500000)
			*(.25+random())*(.55+depth/45)*(1+Math.min(1,Math.abs(conviction))+.4*attention);
		const buying=side==='buy',dir=buying?-1:1;
		const best=buying?m.bid:m.ask;
		const opposite=buying?m.ask:m.bid;
		const available=buying?m.asks:m.bids;
		const desired=Math.max(1,Math.floor(budget/price));
		const wide=Math.abs(m.ask-m.bid)/price>.008;
		const passive=random()<(slow ? .58:owner==='fear' ? .05:.19)+(wide ? .1:0);
		const base=best && Math.abs(best-price)<price*.02?best:this.move(price,dir,1);
		const improve=opposite && Math.abs(base-opposite)>(this.coin?1:tickSize(price)) && random()<.42;
		const p=improve?this.move(base,buying?1:-1,1):this.move(base,dir,Math.floor(random()**2*4));
		const quantity=Math.min(desired,Math.max(1,Math.floor(available*(slow ? .32:.7))),
			buying?Math.floor(cash/(passive?p:opposite||price)):balance.shares-balance.reservedShares);
		if(!quantity)return;
		const requestId=String(++this.serial);
		const result=x.dispatchAgent(owner,passive?{requestId,type:'limit',side,quantity,limitPrice:p}
			:{requestId,type:'market',side,quantity,maxSpend:cash});
		if(result.status==='open')this.remember(result.orderId!,tick+5+Math.floor(random()*(slow?115:36)));
		return result;
	}
}
