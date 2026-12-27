import { Liquidity } from './liquidity.ts';
import { Sidecar } from './sidecar.ts';
import { History, type Period } from './history.ts';
import { stream } from './random.ts';
import { tickSize, nextPrice } from './tick.ts';
import { groups, type Group, Exchange, type Command, type Trade, type Wallet, type Receipt } from './exchange.ts';

export const defaults = {
	seed: 42, warmup: 200, reference: 10000, spread: 2,
	depth: 20, levels: 5, agentShares: 100000, playerCash: 5_000_000
};

export type MarketSignal = {
	outlook: number; sentiment: number; pressure?: number; attention?: number; confusion?: number;
};

export type Phase = '장전' | '장중' | '시간외' | '장후';
export type TradingTime = { phase:Phase; progress:number; day:number };

export type Instructions = {
	note?: string;
	atClose?: boolean;
	take?: number; stop?: number;
	source?: '미수' | '반대매매';
};
type PlayerOrder = Instructions & {
	waiting?: '개장' | 'VI' | '조건';
	note?: string;
	id: number;
	tick: number;
	side: 'buy' | 'sell';
	price: number | null;
	quantity: number;
	filled: number;
	value: number;
	status: 'open' | 'cancelled' | 'filled';
};

export class Simulation {
	private journal = new Map<number, PlayerOrder>();
	private revisions=new Map<string,number>();
	private changed(id:number){
		const owner=this.owners.get(id)!;
		this.revisions.set(owner,(this.revisions.get(owner)??0)+1);
	}
	private open = true;
	private locked = new Set<string>();
	private owners=new Map<number,string>();
	private traders=new Set(['player']);
	addTrader(owner:string,wallet:Wallet){
		this.exchange.addTrader(owner,wallet);
		this.traders.add(owner);
	}
	retireTrader(owner:string){
		this.cancelOrders('연결 종료',owner);
		this.setLocked(true,owner);
		this.traders.delete(owner);
		this.exchange.retireTrader(owner);
		this.revisions.delete(owner);
		for(const [id,trader] of this.owners){
			if(trader!==owner)continue;
			this.owners.delete(id);
			this.journal.delete(id);
		}
		for(const key of this.responses.keys())if(key.startsWith(owner+':'))this.responses.delete(key);
	}

	private waiting = new Map<number,Exclude<Command,{type:'cancel'}>>();
	private ready: number[] = [];
	private draining = false;
	private responses = new Map<string,Receipt>();

	setLocked(value:boolean,owner='player') { if(value)this.locked.add(owner); else this.locked.delete(owner); }

	setOpen(open:boolean) {
		if (open === this.open) return;
		this.open = open;
		if (!open) this.expireOrders('장 마감 만료');
	}

	cancelOrders(reason='위험 관리 취소',owner='player') {
		for (const {id} of this.exchange.account(owner).orders) {
			const order = this.journal.get(id)!;
			this.order({type:'cancel',requestId:'cancel-'+(++this.serial),orderId:id},{},owner);
			order.note = reason;
		}
	}

	expireOrders(reason:string){
		for(const owner of this.traders)this.cancelOrders(reason,owner);
	}

	private checkTriggers(price:number) {
		for (const id of this.waiting.keys()) {
			const o = this.journal.get(id)!;
			if (o.waiting !== '조건') continue;
			const take = o.take !== undefined && price >= o.take;
			const stop = o.stop !== undefined && price <= o.stop;
			if (!take && !stop) continue;
			o.waiting = undefined;
			o.note = take ? '익절 발동' : '손절 발동';
			this.ready.push(id);
		}
	}

	private drain() {
		if (this.draining || !this.open || this.regulation.mode) return;
		this.draining = true;
		// Each activation consumes one parked order. Trades append to this FIFO.
		while (this.ready.length) {
			const id = this.ready.shift()!;
			const command = this.waiting.get(id);
			if (!command) continue;
			this.waiting.delete(id);
			const o = this.journal.get(id)!;
			o.waiting = undefined;
			const result = this.exchange.activate(id,command);
			o.status = result.status === 'rejected' ? 'cancelled' : result.status;
			if (result.reason) o.note = result.reason;
			this.changed(id);
			this.record(result.trades);
		}
		this.draining = false;
	}

	orderHistory(owner='player') {
		return Array.from(this.journal.values()).filter(order=>this.owners.get(order.id)===owner).map(order=>({...order}));
	}

	private liquidity:Liquidity;
	private portfolios=new Set<string>();

	registerFund(id:string,wallet:Wallet,contribution:number){
		this.exchange.register(id,wallet,contribution);
		this.portfolios.add(id);
	}
	fundBalance(id:string){return this.exchange.balance(id)}
	indicators(){return this.liquidity.read(this.exchange,this.tick)}
	// Portfolio managers can only submit ordinary orders against the live book.
	fundTrade(id:string,side:'buy'|'sell',quantity:number,forced=false){
		if(!this.portfolios.has(id)||this.phase!=='장중'||this.regulation.mode||(!forced && this.sidecar.at(this.tick)?.side===side))return [];
		const {cash,reservedCash}=this.exchange.balance(id);
		const result=this.exchange.dispatchAgent(id,{type:'market',requestId:String(++this.serial),side,quantity,maxSpend:cash-reservedCash});
		this.agentFills(id,result);
		return result.trades;
	}
	private exchange: Exchange;
	private config: typeof defaults;
	private seed: number;
	private tick = 0;
	private serial = 0;
	private trend = 0;
	private botRandom: () => number;
	private slowPrice: number;
	private delayedMood = 0;
	private botPhase: number;
	private strategy: number;
	private slowOutlook = 0;
	private attentionMemory = 0;
	private volume = 0;
	private flow = new Map<string,number>();

	get twoSided(){return this.exchange.twoSided}
	diagnostics() {
		return [...groups,'maker','bot',...this.portfolios].map(owner=>({
			owner,shared:this.portfolios.has(owner),...this.exchange.balance(owner),volume:this.flow.get(owner) ?? 0
		}));
	}
	private history:History;
	private phase:Phase='장중';
	private sessionMode=false;
	private closePrice=0;
	private sessionOpen:number|null=null;
	private lastTradeTick=0;
	private activity=0;
	private participation:()=>number;

	private auctionOrder(signal:MarketSignal,anchor=this.closePrice) {
		const {depth,reference}=this.config;
		const bias=(reference*(1+signal.outlook)-anchor)/anchor;
		const interest=Math.max(-.06,Math.min(.06,bias*.5+signal.sentiment*.06+(signal.pressure??0)*.05));
		const buy=this.participation()<.5+interest*3;
		if(this.vi && this.sidecar.at(this.tick)?.side===(buy?'buy':'sell'))return;
		const target=Math.max(1,anchor*(1+interest+(this.participation()-.5)*.025));
		const price=Math.max(1,Math.floor(target/tickSize(target))*tickSize(target));
		this.exchange.dispatchAgent(buy?'value':'retail',{
			type:'limit',requestId:String(++this.serial),side:buy?'buy':'sell',
			limitPrice:price,quantity:1+Math.floor(this.participation()**2*depth*Math.min(15,6*Math.sqrt(10000/price)))
		},true);
	}

	private sidecar=new Sidecar();

	private convertClosingOrders() {
		const orders=[...this.traders].flatMap(owner=>this.exchange.account(owner).orders).sort((a,b)=>a.id-b.id);
		for(const {id} of orders){
			const order=this.journal.get(id)!;
			if(!order.atClose || order.status!=='open') continue;
			const result=this.exchange.convertAtClose(id,this.owners.get(id));
			order.note='마감 시장가 전환'+(result.status==='filled'?'':' · 잔량 취소');
			order.status=result.status==='filled'?'filled':'cancelled';
			this.changed(id);
			this.record(result.trades);
		}
	}

	private closingBids:{quantity:number;price:number}[]=[];
	scoringBids(){
		return this.coin || this.phase==='장중' ? this.exchange.quote(this.vi,true).bids : this.closingBids;
	}

	private lastBook?:ReturnType<Exchange['quote']>;

	private regularTicks=1200;
	private volumePerTick=0;
	private vi=false;
	get regulation(){return this.sidecar.status(this.tick)}

	private settleAuction(vi:boolean) {
		const result=this.exchange.clearAuction(vi ? this.exchange.price??this.closePrice : this.closePrice);
		this.vi=false;
		for(const [id] of this.waiting){
			const order=this.journal.get(id)!;
			if(order.waiting!==(vi?'VI':'개장'))continue;
			order.waiting=undefined;
			this.waiting.delete(id);
			if(result.cancelled.includes(id)){
				order.status='cancelled';
				order.note='단일가 미체결 잔량 취소';
			}
			this.changed(id);
		}
		this.record(result.trades,true);
	}

	beginPre(signal:MarketSignal,regularTicks=1200) {
		if(!this.sessionMode)this.volumePerTick=this.volume/Math.max(1,this.tick);
		this.regularTicks=regularTicks;
		this.sessionMode=true;
		this.volume=0;
		this.sessionOpen=null;
		if (this.coin) return;
		this.lastBook ??= this.exchange.quote();
		this.liquidity.reset();
		this.phase='장전';
		this.open=false;
		this.exchange.closeRegular();
		this.closePrice=this.exchange.price ?? this.config.reference;
		for (let i=0;i<5;i++) this.auctionOrder(signal);
	}

	private changePhase(time:TradingTime) {
		if (this.coin || this.phase===time.phase) return;
		this.phase=time.phase;
		if (this.phase==='장중') {
			this.open=true;
			this.sidecar.reset(this.tick,this.regularTicks,true,this.volumePerTick);
			this.settleAuction(false);
		} else if (this.phase==='시간외') {
			this.volumePerTick=this.volume/this.regularTicks;
			this.closingBids=this.exchange.quote(false,true).bids;
			this.lastBook=this.exchange.quote();
			this.expireOrders('장 마감 만료');
			this.closePrice=this.exchange.price ?? this.config.reference;
			this.exchange.closeRegular();
		} else if (this.phase==='장후') {
			this.open=false;
			this.expireOrders('시간외 마감 만료');
			this.exchange.closeRegular();
		}
	}

	private closingTrade() {
		if (this.participation()>.07) return;
		const buy=this.participation()<.5;
		const owner=buy?'value':'retail';
		const result=this.exchange.dispatchAgent(owner,{
			type:'limit',requestId:String(++this.serial),side:buy?'buy':'sell',
			limitPrice:this.closePrice,quantity:1+Math.floor(this.participation()*this.config.depth/3)
		});
		this.agentFills(owner,result);
	}

	private coin: boolean;
	constructor(options: Partial<typeof defaults> = {}, wallet?: Wallet, coin = false, bot?: {id:number;wallet:Wallet}) {
		this.coin = coin;
		const c = this.config = { ...defaults, ...options };
		for (const [key, value] of Object.entries(c)) {
			if (!Number.isSafeInteger(value) || value < (['seed','warmup'].includes(key) ? 0 : 1))
				throw Error('Invalid setting: ' + key);
		}
		if (!coin && c.reference % tickSize(c.reference)) throw Error('Invalid reference price');
		this.seed = c.seed;
		this.participation=stream(c.seed,505);
		this.history=new History();
		this.liquidity=new Liquidity(c,coin);
		this.botRandom = stream(c.seed,404);
		this.botPhase = Math.floor(this.botRandom()*77);
		this.strategy = (bot?.id ?? 0)%4;
		this.slowPrice = c.reference;
		// Distribute the original four lots of stock and cash without creating extra supply.
		const allocation = (shares:number) => ({cash:shares*c.reference,shares});
		const lot = Math.floor(c.agentShares/10);
		this.exchange = new Exchange({
			maker:allocation(c.agentShares), value:allocation(7*lot), long:allocation(4*lot),
			theme:allocation(3*lot), momentum:allocation(5*lot), fear:allocation(2*lot),
			mistake:allocation(lot), retail:allocation(3*c.agentShares-24*lot), bot:allocation(2*lot),
			player: { cash: wallet?.cash ?? c.playerCash, shares: 0 }
		}, { playerWallet: wallet, botWallet:bot?.wallet, unit: coin ? () => 1 : tickSize });
		for (let i = 0; i < c.warmup; i++) this.step();
	}

	// Generate older chart data backwards from the reference price. No exchange,
	// wallet or live random stream is touched by these synthetic trades.
	seedHistory(years:number, endDay=0) {
		const {seed,reference,depth}=this.config;
		const random=stream(seed,606);
		const days=years*360-180;
		const activity=depth<=12 ? .035 : depth<=20 ? .085 : depth<35 ? .16 : .32;
		const trades=[];
		let price=reference;
		let drift=0,interest=1;
		// Work backwards in short regimes to join the live warmup at reference.
		// Quiet days retain their close and contribute no volume.
		for(let d=1;d<=days;d++){
			if(d===1 || random()<.065){
				drift=(random()-.5)*.28;
				interest=.55+random()**2*2.3;
			}
			for(let i=0;i<13;i++){
				if((d!==1 || i!==0) && random()>activity*interest)continue;
				const budget=(45000+random()**3*1800000)*(.55+depth/45)*interest;
				const quantity=Math.max(1,Math.min(depth*14,Math.floor(budget/price)));
				trades.push({day:endDay-d,price,quantity});
				const direction=random()<.5+drift+(reference-price)/reference*.25?1:-1;
				const steps=1+Math.floor(random()**3*4*interest);
				for(let n=0;n<steps;n++)price=this.coin?Math.max(1,price+direction):nextPrice(price,direction);
			}
		}
		for(let day=endDay-days;day<endDay;day++){
			this.history.advance(day-endDay,day,price);
			while(trades.at(-1)?.day===day){
				const trade=trades.pop()!;
				price=trade.price;
				this.history.trade(price,trade.quantity);
			}
		}
	}

	private random() {
		this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
		return this.seed / 2 ** 32;
	}

	private record(trades: readonly Trade[],auction=false) {

		this.liquidity.observe(trades,auction);
		for (const {price, quantity, buyOrderId, sellOrderId} of trades) {
			this.volume+=quantity;
			if (this.sessionOpen===null) this.sessionOpen=price;
			// A resting player order can fill during any agent's turn.
			for(const id of [buyOrderId,sellOrderId]){
				const order=this.journal.get(id);
				if(!order)continue;
				order.filled += quantity;
				order.value += price * quantity;
				if (order.filled === order.quantity) order.status = 'filled';
				this.changed(id);
			}
			if (this.phase==='장중') this.checkTriggers(price);
			this.lastTradeTick=this.tick;
			this.history.trade(price,quantity);
		}
		if (trades.length && this.sessionMode && !this.coin && this.phase==='장중') {
			this.sidecar.observe(this.tick,trades[trades.length-1].price,trades.reduce((sum,t)=>sum+t.quantity,0));
			if(!this.vi && this.regulation.mode==='VI'){
				this.exchange.beginVolatilityAuction();
				this.vi=true;
			}
		}
		this.drain();
	}

	order(command: Command, options: Instructions = {},owner='player'): Receipt {
		const key=owner+':'+command.requestId;
		const prior = this.responses.get(key);
		if (prior) return prior;
		const reject = (reason:string):Receipt => {
			const receipt:Receipt = {status:'rejected',reason,trades:[]};
			this.responses.set(key,receipt);
			return receipt;
		};
		const conditional = options.take !== undefined || options.stop !== undefined;
		if (command.type !== 'cancel') {
			const {mode,creditBlocked}=this.regulation;
			if(mode==='거래정지')return reject('거래정지 중 · 취소만 가능합니다.');
			if(mode && options.source)return reject('VI 중 미수 및 반대매매 제한');
			if(creditBlocked && options.source==='미수')return reject('투자경고·위험 종목 미수 제한');
			if (options.atClose && (this.coin || !this.sessionMode || this.phase==='시간외' || command.type!=='limit' || conditional))
				return reject('조건부지정가는 주식 정규장과 개장 예약에만 가능합니다.');
			if (options.source!=='반대매매' && this.sidecar.at(this.tick)?.side===command.side)
				return reject('사이드카 발동 중 · 해당 방향의 신규 주문이 제한됩니다.');
			if (this.locked.has(owner) && !(options.source === '반대매매' && command.side === 'sell' && command.type==='market' && !conditional)) return reject('반대매매 중 주문 제한');
			if (conditional) {
				if (command.side !== 'sell') return reject('조건부 매도만 가능합니다.');
				for (const n of [options.take,options.stop]) {
					if (n !== undefined && (!Number.isSafeInteger(n) || n<=0 || (!this.coin && n%tickSize(n))))
						return reject('발동 가격과 호가 단위를 확인하세요.');
				}
				if (options.take && options.stop && options.take<=options.stop) return reject('익절가는 손절가보다 높아야 합니다.');
			}
		}
		if (this.phase==='시간외' && command.type!=='cancel') {
			if (conditional || command.type!=='limit' || command.limitPrice!==this.closePrice)
				return reject('시간외에는 종가 지정가 주문만 가능합니다.');
			options={...options,note:'시간외 종가'};
		}
		const park = !this.open || this.vi || conditional;
		const auction=this.sessionMode && park && !conditional;
		const receipt = this.exchange.dispatch(owner, command, park, auction, this.vi ? this.exchange.price??this.closePrice : this.closePrice);
		this.responses.set(key,receipt);
		if (receipt.trades.length) this.activity=Math.min(.15,this.activity+.05);
		if (receipt.status !== 'rejected' && receipt.orderId !== undefined) {
			const id = receipt.orderId;
			if (command.type === 'cancel') {
				const original = this.journal.get(id);
				this.waiting.delete(id);
				if (original) original.status = 'cancelled';
			} else {
				if (park) this.waiting.set(id,{...command});
				this.owners.set(id,owner);
				this.journal.set(id, {
					...options, waiting:conditional?'조건':this.vi?'VI':park?'개장':undefined,
					id, tick: this.tick, side: command.side, quantity: command.quantity,
					price: command.type === 'limit' ? command.limitPrice : null,
					filled: 0, value: 0, status: receipt.status
				});
			}
			this.changed(id);
		}
		this.record(receipt.trades);
		if (conditional && this.open && receipt.orderId) {
			const current = this.exchange.price;
			if (current !== null) this.checkTriggers(current);
			this.drain();
		}
		return receipt;
	}


	summary(owner='player') {
		return { regulation:this.regulation, sidecar:this.sidecar.at(this.tick), elapsedTicks:this.tick-this.lastTradeTick, volume:this.volume, revision:this.revisions.get(owner)??0, price: this.exchange.price ?? this.config.reference,
			position: this.exchange.account(owner) };
	}

	snapshot(period:Period='일',owner='player') {
		const auction=this.sessionMode && !this.open;
		return { regulation:this.regulation, sidecar:this.sidecar.at(this.tick), tick: this.tick, ...(auction && this.lastBook ? this.lastBook : this.exchange.quote(this.vi)), player: this.exchange.account(owner),
			sessionOpen:this.sessionOpen, closePrice:this.closePrice, candles:this.history.read(period) };
	}

	private tradeBot(bias:number,live=false) {
		if (Math.abs(bias)<.035) return;
		const owner = 'bot';
		const account = this.exchange.balance(owner);
		const side = bias>0 ? 'buy' : 'sell';
		if(this.sidecar.at(this.tick)?.side===side) return;
		if(live){
			const result=this.liquidity.decide(this.exchange,this.tick,owner,side,this.exchange.price??this.config.reference,bias,this.attentionMemory);
			if(result)this.agentFills(owner,result);
			return;
		}
		const amount = 1+Math.floor(this.config.depth*Math.min(.4,Math.abs(bias))*this.botRandom());
		const quantity = side==='sell' ? Math.min(amount,account.shares) : amount;
		if (!quantity || (side==='buy' && !account.cash)) return;
		const receipt = this.exchange.dispatchAgent(owner,{
			type:'market', requestId:String(++this.serial), side, quantity, maxSpend:account.cash
		});
		this.agentFills(owner,receipt);
	}

	private agentFills(owner:string,receipt:Receipt) {
		const filled=receipt.trades.reduce((sum,t)=>sum+t.quantity,0);
		this.flow.set(owner,(this.flow.get(owner) ?? 0)+filled);
		this.record(receipt.trades);
	}

	step(signal: MarketSignal = { outlook: 0, sentiment: 0 }, time?:TradingTime) {
		this.tick++;
		// The final regular trade belongs to the previous daily candle.
		if (!this.coin && this.phase==='장중' && time?.phase==='시간외') {
			if(this.vi)this.settleAuction(true);
			this.convertClosingOrders();
			this.sidecar.reset();
		}
		this.history.advance(this.tick,time?.day??Math.floor(this.tick/25),time && (this.coin || time.phase==='장중' || time.phase==='시간외') ? this.exchange.price ?? this.config.reference : null);
		let passiveOnly=false;
		const opening = !this.open && time?.phase==='장중';
		if (time) {
			this.changePhase(time);
			if (this.phase==='장전' && this.participation()<.16) this.auctionOrder(signal);
			if (this.phase==='시간외') return this.closingTrade();
			if (this.phase==='장중') {
				if(this.vi && !this.regulation.mode)this.settleAuction(true);
				if(this.vi && this.participation()<.16)this.auctionOrder(signal,this.exchange.price??this.closePrice);
				if(this.regulation.mode)return;
				const depth=this.config.depth;
				const base=depth<=12 ? .009 : depth<=20 ? .045 : depth<35 ? .12 : .32;
				const peak=time.phase==='장중' ? 1+2*Math.exp(-time.progress*15)+1.5*time.progress**10 : 1.65;
				this.activity*=.96;
				const chance=Math.min(.95,(base+(signal.attention??0)*.44+this.activity)*peak);
				passiveOnly=!opening && this.exchange.price!==null && this.participation()>=chance;
				if(passiveOnly && !this.liquidity.needsQuotes(this.exchange,this.tick))return;
				if(!passiveOnly)this.activity=Math.min(.09,this.activity+.004);
			}
		}
		if (!this.open) return;
		const { reference, depth, spread } = this.config;
		const price = this.exchange.price ?? reference;
		const request = () => String(++this.serial);
		const distance = spread * (this.coin ? 1 : tickSize(price));
		if(time){
			this.liquidity.maintain(this.exchange,this.tick,price,signal.attention??0,trades=>{
				this.record(trades);
				return !this.regulation.mode;
			});
		}else{
			const maker = this.exchange.account('maker');
			for (const order of maker.orders)
				this.exchange.dispatchAgent('maker', { type: 'cancel', requestId: request(), orderId: order.id });

			// Requote around the last execution, shading quotes to reduce inventory risk.
			const skew = Math.trunc((maker.shares - this.config.agentShares) / (depth * 40));
			const center = Math.max(distance + 1, price - (this.coin ? 1 : tickSize(price)) * Math.max(-0.25, Math.min(0.25, skew)));
			for (const side of ['buy','sell'] as const) {
				const target = center + (side === 'buy' ? -distance : distance);
				const direction = side === 'buy' ? -1 : 1;
				let limitPrice = this.coin ? Math.round(target) : target % tickSize(target) ? nextPrice(target, direction) : target;
				for (let level = 0; level < this.config.levels; level++) {
					const balance = this.exchange.balance('maker');
					const capacity = side === 'buy'
						? Math.floor((balance.cash - balance.reservedCash) / limitPrice)
						: balance.shares - balance.reservedShares;
					const quantity = Math.min(depth, capacity);
					if (!quantity) break;
					this.record(this.exchange.dispatchAgent('maker', {
						requestId: request(), type: 'limit', side, limitPrice, quantity
					}).trades);
					if (limitPrice === 1 && direction === -1) break;
					limitPrice = this.coin ? limitPrice + direction : nextPrice(limitPrice, direction);
				}
			}

		}

		for (const id of this.waiting.keys()) {
			if (this.journal.get(id)?.waiting === '개장') this.ready.push(id);
		}
		this.drain();
		if (opening || passiveOnly || this.regulation.mode) return;
		const book=time?this.indicators():null;
		const pressure = signal.pressure ?? 0;
		const attention = signal.attention ?? 0;
		const confusion = signal.confusion ?? 0;
		const mood = signal.sentiment - Math.max(0,confusion) + pressure;
		const gap = (reference*(1+signal.outlook)-price)/(distance*40);
		this.slowOutlook += (signal.outlook-this.slowOutlook)*.015;
		this.slowPrice += (price-this.slowPrice)*.03;
		this.delayedMood += (mood-this.delayedMood)*.08;
		this.attentionMemory += (attention-this.attentionMemory)*.04;
		if (signal.pressure !== undefined) {
			const time = this.tick+this.botPhase;
			const drift = (this.slowPrice-price)/(distance*18);
			// Contrarian, news follower, portfolio rebalancer, and short-term trader.
			switch (this.strategy) {
				case 0: if (time%11===0) this.tradeBot(drift,!!book); break;
				case 1: if (time%7===0) this.tradeBot(this.delayedMood+this.trend/(distance*12),!!book); break;
				case 2: if (time%13===0) {
					const inventory = this.exchange.balance('bot').shares;
					const target = this.config.agentShares*.2;
					this.tradeBot(gap*.18+(target-inventory)/target,!!book);
				} break;
				case 3: if (time%5===0) this.tradeBot(this.trend/(distance*8)-drift*.2,!!book); break;
			}
		}

		// Sample a single group order per tick, with extra activity on salient news.
		const draw = this.random();
		let owner:Group;
		let bias:number;
		if (draw<.25) {
			owner='value'; bias=gap;
		} else if (draw<.39) {
			owner='momentum'; bias=this.trend/(distance*5)+pressure*.35;
		} else if (draw<.49) {
			owner='long'; bias=(reference*(1+this.slowOutlook)-price)/(distance*90);
		} else if (draw<.59) {
			owner='fear';
			const target = Math.max(1,2*Math.floor(this.config.agentShares/10));
			const deficit = 1-this.exchange.balance(owner).shares/target;
			// Risk-averse investors rebuild inventory only once the selloff subsides.
			bias = Math.min(0,this.trend/(distance*6))+pressure;
			if (this.trend > -distance && pressure>=0) bias += deficit*.65;
		} else if (draw<.72 && confusion) {
			owner='mistake'; bias=confusion*3;
		} else if (draw<.73+attention*.12 && (attention || this.attentionMemory>.04)) {
			owner='theme'; bias=mood*1.4+Math.sign(mood)*(attention-this.attentionMemory)*.35;
		} else {
			owner='retail'; bias=0;
		}
		if(book){
			const trust=book.turnover/(book.turnover+book.cancellations+1);
			const flow=book.pressure*.22+book.imbalance*trust*.27;
			if(owner==='value'||owner==='long') bias-=flow*.55;
			else if(owner==='momentum'||owner==='theme') bias+=flow;
			else if(owner==='fear') bias+=Math.min(0,flow)-book.volatility*12;
			else bias+=flow*.28;
		}
		const side = this.random() < 0.5 + Math.max(-0.45, Math.min(0.45, bias)) ? 'buy' : 'sell';
		if(book){
			if(!this.regulation.mode && this.sidecar.at(this.tick)?.side!==side){
				const result=this.liquidity.decide(this.exchange,this.tick,owner,side,price,bias,attention);
				if(result)this.agentFills(owner,result);
			}
		}else{
			const balance = this.exchange.balance(owner);
			const quantity = Math.min(1 + Math.floor(this.random() * depth * (.5 + attention*.18)), side === 'sell' ? balance.shares : depth);
			if (this.sidecar.at(this.tick)?.side!==side && quantity && (side === 'sell' || balance.cash)) {
				const result = this.exchange.dispatchAgent(owner, {
					requestId: request(), type: 'market', quantity, side, maxSpend: balance.cash
				});
				this.agentFills(owner,result);
			}
		}
		this.trend = this.trend * 0.85 + (this.exchange.price ?? price) - price;
	}
}
