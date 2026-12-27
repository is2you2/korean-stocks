import { tickSize } from './tick.ts';

export const groups = ['value','long','theme','momentum','fear','mistake','retail'] as const;
export type Group = typeof groups[number];
export type Side = 'buy' | 'sell';
export type Command = { requestId: string } & (
	| { type: 'cancel'; orderId: number }
	| ({ side: Side; quantity: number } & (
		| { type: 'limit'; limitPrice: number }
		| { type: 'market'; maxSpend?: number }
	))
);
type Balance = { cash: number; shares: number };
export type Wallet = { cash: number; reservedCash: number };
type Account = { wallet: Wallet; averagePrice: number; shares: number; reservedShares: number };
type Order = { wasResting?:boolean; auction?: boolean; cap?: number; maxSpend?: number; id: number; owner: string; side: Side; price: number; remaining: number };
export type Trade = { price: number; quantity: number; buyOrderId: number; sellOrderId: number };
export type Receipt = Readonly<{
	status: 'filled' | 'open' | 'cancelled' | 'rejected';
	reason?: string;
	orderId?: number;
	remaining?: number;
	trades: readonly Readonly<Trade>[];
}>;

const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const reject = (reason: string): Receipt => ({ status: 'rejected', reason, trades: [] });

// One sorted entry per price, insertion order within a level is time priority.
class Queue {
	private prices:number[]=[];
	private levels=new Map<number,Map<number,Order>>();
	private index=new Map<number,Order>();
	private sign:number;
	constructor(side:Side){ this.sign=side==='buy'?-1:1; }
	*[Symbol.iterator](){
		for(const price of this.prices) yield* this.levels.get(price)!.values();
	}
	get best(){ return this.levels.get(this.prices[0])?.values().next().value; }
	get(id:number){return this.index.get(id)}
	add(order:Order){
		const {price,id}=order;
		if(!this.levels.has(price)){
			const i=this.prices.findIndex(p=>this.sign*(p-price)>0);
			this.prices.splice(i<0?this.prices.length:i,0,price);
			this.levels.set(price,new Map());
		}
		this.levels.get(price)!.set(id,order);
		this.index.set(id,order);
	}
	remove(order:Order){
		const {price,id}=order;
		const level=this.levels.get(price)!;
		level.delete(id);
		this.index.delete(id);
		if(!level.size){
			this.levels.delete(price);
			this.prices.splice(this.prices.indexOf(price),1);
		}
	}
}

// One instrument. Balances include reservations. Aggregate supply bounds every account.
export class Exchange {
	private accounts = new Map<string, Account>();
	private receipts = new Map<string, Map<string, Receipt>>();
	private book = { buy: new Queue('buy'), sell: new Queue('sell') };
	private sequence = 0;
	private traders=new Set(['player']);

	addTrader(owner:string,wallet:Wallet){
		if(this.accounts.has(owner))throw Error('Duplicate trader');
		this.traders.add(owner);
		this.accounts.set(owner,{wallet,shares:0,averagePrice:0,reservedShares:0});
		this.receipts.set(owner,new Map());
	}
	// Keep the inactive balance in the ledger, never recycle it into another player.
	retireTrader(owner:string){
		this.traders.delete(owner);
		this.receipts.delete(owner);
	}

	private parked = new Map<number, Order>();
	private lastPrice: number | null = null;

	private unit: (price: number) => number;
	constructor(initial: Record<string, Balance>, options: {
		playerWallet?: Wallet; botWallet?: Wallet; unit?: (price: number) => number
	} = {}) {
		this.unit = options.unit ?? tickSize;
		let cash = 0, shares = 0;
		for (const [id, b] of Object.entries(initial)) {
			cash += b.cash;
			shares += b.shares;
			if (!id || ![b.cash, b.shares, cash, shares].every(n => Number.isSafeInteger(n) && n >= 0))
				throw Error('Invalid initial allocation');
			const wallet = id === 'player' && options.playerWallet
				? options.playerWallet : id==='bot' && options.botWallet ? options.botWallet : { cash: b.cash, reservedCash: 0 };
			this.accounts.set(id, { wallet, averagePrice: 0, shares: b.shares, reservedShares: 0 });
			this.receipts.set(id, new Map());
		}
	}

	// Transfer an existing investor's cash into a cross-instrument account.
	register(id:string,wallet:Wallet,contribution:number){
		const donor=this.accounts.get('retail')!.wallet;
		if(this.accounts.has(id) || !Number.isSafeInteger(contribution) || contribution<0 ||
			donor.cash-donor.reservedCash<contribution) throw Error('Invalid fund allocation');
		donor.cash-=contribution;
		wallet.cash+=contribution;
		this.accounts.set(id,{wallet,shares:0,reservedShares:0,averagePrice:0});
		this.receipts.set(id,new Map());
	}
	get twoSided(){return !!this.book.buy.best && !!this.book.sell.best}
	resting(id:number){return this.book.buy.get(id)??this.book.sell.get(id)}
	get price() { return this.lastPrice; }

	// Agents need balances, not a copy of every resting order.
	balance(id:string) {
		const a = this.accounts.get(id)!;
		return { ...a.wallet, shares:a.shares, reservedShares:a.reservedShares };
	}

	account(id: string) {
		const balance = this.accounts.get(id);
		if (!balance) throw Error('Unknown account');
		const orders = [...this.book.buy, ...this.book.sell, ...this.parked.values()]
			.filter(o => o.owner === id).map(({ id, side, price, remaining }) => ({ id, side, price, remaining }));
		return { ...balance.wallet, averagePrice: balance.averagePrice, shares: balance.shares, reservedShares: balance.reservedShares, orders };
	}

	quote(auction=false, excludePlayers=false) {
		const orders = auction ? [...this.parked.values()].filter(o=>o.auction) : null;
		const levels = (side:Side) => {
			const totals = new Map<number, number>();
			for (const o of orders ?? this.book[side]) {
				if ((!excludePlayers || !this.traders.has(o.owner)) && o.side===side && o.price) totals.set(o.price,(totals.get(o.price) ?? 0)+o.remaining);
			}
			return Array.from(totals, ([price, quantity]) => ({ price, quantity }))
				.sort((a,b)=>side==='buy'?b.price-a.price:a.price-b.price);
		};
		return { lastPrice: this.lastPrice, bids: levels('buy'), asks: levels('sell') };
	}

	// Release the active book without touching reservations for the next opening.
	closeRegular() {
		for (const side of ['buy','sell'] as const) {
			for (const order of this.book[side]) {
				this.reserve(order,-order.remaining);
			}
			this.book[side]=new Queue(side);
		}
	}

	// Compute the same affordable quantities for price discovery and settlement.
	// Market orders share only unreserved cash, in arrival order.
	private marketQuantities(orders:Order[],price:number) {
		const free=new Map<Wallet,number>();
		const quantities=new Map<number,number>();
		for(const order of orders){
			if(order.cap===undefined)continue;
			const {wallet}=this.accounts.get(order.owner)!;
			const extra=free.get(wallet)??(wallet.cash-wallet.reservedCash);
			const budget=Math.min(order.maxSpend??order.cap,order.cap+extra);
			const quantity=Math.min(order.remaining,Math.floor(budget/price));
			quantities.set(order.id,quantity);
			free.set(wallet,extra-Math.max(0,quantity*price-order.cap));
		}
		return quantities;
	}

	indicative(reference:number) {
		const orders = [...this.parked.values()].filter(o=>o.auction);
		const prices = new Set([reference,...orders.map(o=>o.price).filter(Boolean)]);
		let price=reference, volume=0, imbalance=Infinity;
		for (const candidate of prices) {
			const quantities=this.marketQuantities(orders,candidate);
			let buys=0,sells=0;
			for (const o of orders) {
				if (o.side==='buy' && (!o.price || o.price>=candidate))
					buys+=quantities.get(o.id)??o.remaining;
				if (o.side==='sell' && o.price<=candidate) sells+=o.remaining;
			}
			const matched=Math.min(buys,sells), gap=Math.abs(buys-sells);
			if (matched>volume || (matched===volume && (gap<imbalance ||
				(gap===imbalance && Math.abs(candidate-reference)<Math.abs(price-reference))))) {
				price=candidate;
				volume=matched;
				imbalance=gap;
			}
		}
		return {price:volume?price:null,volume};
	}

	beginVolatilityAuction() {
		// Move live limits without releasing reservations or changing priority.
		for (const side of ['buy','sell'] as const) {
			for (const order of this.book[side]) {
				order.auction=true;
				order.wasResting=true;
				this.parked.set(order.id,order);
			}
			this.book[side]=new Queue(side);
		}
	}

	clearAuction(reference:number) {
		const {price}=this.indicative(reference);
		const orders=[...this.parked.values()].filter(o=>o.auction);
		const trades:Trade[]=[];
		const quantities=this.marketQuantities(orders,price??reference);
		for (const o of orders) {
			this.parked.delete(o.id);
			this.reserve(o,-o.remaining);
		}
		if (price!==null) {
			const buys=orders.filter(o=>o.side==='buy' && (!o.price || o.price>=price))
				.sort((a,b)=>(b.price||Infinity)-(a.price||Infinity)||a.id-b.id);
			const sells=orders.filter(o=>o.side==='sell' && o.price<=price)
				.sort((a,b)=>a.price-b.price||a.id-b.id);
			let j=0;
			for (const buy of buys) {
				let budget=quantities.get(buy.id)??buy.remaining;
				while (buy.remaining && budget && j<sells.length) {
					const sell=sells[j];
					const quantity=Math.min(buy.remaining,sell.remaining,budget);
					this.settle(this.accounts.get(buy.owner)!,this.accounts.get(sell.owner)!,price,quantity);
					trades.push({buyOrderId:buy.id,sellOrderId:sell.id,quantity,price});
					buy.remaining-=quantity;
					sell.remaining-=quantity;
					budget-=quantity;
					if (!sell.remaining) j++;
				}
			}
		}
		const cancelled:number[]=[];
		for (const o of orders) {
			if (!o.remaining || (!o.wasResting && !this.traders.has(o.owner))) continue;
			if (!o.price) cancelled.push(o.id);
			else {
				this.reserve(o,o.remaining);
				this.book[o.side].add(o);
			}
		}
		return {trades,cancelled};
	}

	private settle(buyer:Account,seller:Account,price:number,amount:number) {
		const cost = amount*price;
		buyer.wallet.cash-=cost;
		buyer.averagePrice=(buyer.averagePrice*buyer.shares+cost)/(buyer.shares+amount);
		buyer.shares+=amount;
		seller.wallet.cash+=cost;
		seller.shares-=amount;
		if (!seller.shares) seller.averagePrice=0;
		this.lastPrice=price;
	}

	// Local agents generate commands once. Only external requests require replay storage.
	dispatchAgent(owner: string, command: Command, auction=false): Receipt {
		if(!this.accounts.has(owner)) return reject('Unknown investor');
		return this.execute(owner, command, auction, undefined, auction);
	}

	dispatch(owner: string, command: Command, park = false, auction = false, reference?:number): Receipt {
		const history = this.receipts.get(owner);
		if (!history || typeof command?.requestId !== 'string' || !command.requestId.trim())
			return reject('잘못된 계정 또는 요청 번호');
		const prior = history.get(command.requestId);
		if (prior) return prior;
		const result = this.execute(owner, command, park || auction, undefined, auction, reference);
		for (const trade of result.trades) Object.freeze(trade);
		Object.freeze(result.trades);
		history.set(command.requestId, Object.freeze(result));
		return result;
	}

	private reserve(order: Order, delta: number) {
		const account = this.accounts.get(order.owner)!;
		if (order.cap !== undefined) account.wallet.reservedCash += Math.sign(delta)*order.cap;
		else if (order.side === 'buy') account.wallet.reservedCash += delta * order.price;
		else account.reservedShares += delta;
	}

	// A parked order reserves assets without entering the visible book.
	activate(id: number, command: Exclude<Command, {type:'cancel'}>): Receipt {
		const saved = this.parked.get(id);
		if (!saved) return reject('예약 없음');
		this.parked.delete(id);
		this.reserve(saved, -saved.remaining);
		return this.execute(saved.owner, command, false, id);
	}

	// Release only this order's reservation and retain its journal ID for fills.
	convertAtClose(id:number,owner='player'):Receipt {
		const order=this.account(owner).orders.find(o=>o.id===id);
		if(!order || this.parked.has(id)) return reject('전환할 지정가 주문이 없습니다.');
		this.execute(owner,{type:'cancel',requestId:'close',orderId:id});
		const {cash,reservedCash}=this.balance(owner);
		return this.execute(owner,{type:'market',requestId:'close',side:order.side,
			quantity:order.remaining,maxSpend:cash-reservedCash},false,id);
	}

	private execute(owner: string, c: Command, park = false, existingId?: number, auction = false, reference?:number): Receipt {
		if (c.type === 'cancel') {
			const parked = this.parked.get(c.orderId);
			if (parked && parked.owner === owner) {
				this.parked.delete(c.orderId);
				this.reserve(parked, -parked.remaining);
				return { status:'cancelled', orderId:parked.id, remaining:parked.remaining, trades:[] };
			}
			for (const queue of Object.values(this.book)) {
				const order=queue.get(c.orderId);
				if(!order || order.owner!==owner) continue;
				queue.remove(order);
				this.reserve(order, -order.remaining);
				return { status: 'cancelled', orderId: order.id, remaining: order.remaining, trades: [] };
			}
			return reject('취소할 주문이 없습니다');
		}

		const { side, quantity } = c;
		if ((side !== 'buy' && side !== 'sell') || !positive(quantity) ||
			(c.type !== 'limit' && c.type !== 'market')) return reject('주문 형식 오류');
		const account = this.accounts.get(owner)!;
		const buying = side === 'buy';
		const limit = c.type === 'limit' ? c.limitPrice : undefined;
		let budget = account.wallet.cash - account.wallet.reservedCash;
		if (c.type === 'limit') {
			if (!positive(limit) || !positive(limit * quantity)) return reject('가격 또는 주문 금액 오류');
			if (limit % this.unit(limit)) return reject('호가 단위 오류');
			if (buying && limit * quantity > budget) return reject('주문 가능 금액 부족');
		} else if (buying) {
			if (!positive(c.maxSpend) || c.maxSpend > budget) return reject('매수 한도 오류');
			budget = c.maxSpend;
		}
		if (!buying && quantity > account.shares - account.reservedShares) return reject('매도 가능 수량 부족');

		const id = existingId ?? ++this.sequence;
		if (park) {
			let cap:number|undefined;
			if(buying && limit===undefined){
				cap=auction && reference!==undefined ? reference*quantity : budget;
				if(!positive(cap) || cap>budget)return reject('주문 가능 금액 부족');
			}
			if (auction) for (const o of this.parked.values()) {
				if (o.auction && o.owner===owner && o.side!==side &&
					(!limit || !o.price || (buying ? limit>=o.price : limit<=o.price))) return reject('반대편 단일가 예약과 자기 체결 위험');
			}
			const order = {id,owner,side,auction,price:limit ?? 0,remaining:quantity,cap,maxSpend:budget};
			this.parked.set(id,order);
			this.reserve(order,quantity);
			return {status:'open', orderId:id, remaining:quantity, trades:[]};
		}
		const trades: Trade[] = [];
		const opposite = this.book[buying ? 'sell' : 'buy'];
		let remaining = quantity;
		let reason: string | undefined;
		while (remaining) {
			const maker = opposite.best;
			if (!maker) break;
			const price = maker.price;
			if (limit !== undefined && (buying ? price > limit : price < limit)) break;
			if (maker.owner === owner) {
				reason = '자기 체결 방지';
				break;
			}
			const amount = Math.min(remaining, maker.remaining, buying ? Math.floor(budget / price) : remaining);
			if (!amount) break;
			const other = this.accounts.get(maker.owner)!;
			const [buyer, seller] = buying ? [account, other] : [other, account];
			const cost = amount * price;
			this.reserve(maker, -amount);
			this.settle(buyer,seller,price,amount);
			if (buying) budget -= cost;
			remaining -= amount;
			maker.remaining -= amount;
			if (!maker.remaining) opposite.remove(maker);
			trades.push({ price, quantity: amount, buyOrderId: buying ? id : maker.id, sellOrderId: buying ? maker.id : id });
		}

		if (remaining && limit !== undefined && !reason) {
			const order = { id, owner, side, price: limit, remaining };
			this.reserve(order, remaining);
			this.book[side].add(order);
			return { status: 'open', orderId: id, remaining, trades };
		}
		return { status: remaining ? 'cancelled' : 'filled', orderId: id, remaining, trades, reason };
	}
}
