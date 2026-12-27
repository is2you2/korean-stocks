import type { Receipt, Wallet } from './exchange.ts';
import type { createMarket } from './market.ts';

export const rules = { term:2, dailyBps:10, minimumRatio:130, lenderCash:1_000_000_000 };
export const weekday = (day:number) => day%7<5;
export function dueDay(day:number) {
	let left = rules.term;
	while (left) if (weekday(++day)) left--;
	return day;
}

export class MarginAccount {
	private principal = 0;
	private interest = 0;
	private due = 0;
	private lastCharge = 0;
	private liquidating = false;
	private bankrupt = false;
	private frozenThrough=0;
	private lender = rules.lenderCash;
	private serial = 0;
	private receipts = new Map<string,Receipt>();
	private wallet:Wallet;
	private instruments:ReturnType<typeof createMarket>;
	private sessions:boolean;
	private owner:string;
	private note = '';

	constructor(wallet:Wallet, instruments:ReturnType<typeof createMarket>, sessions=false,owner='player') {
		this.owner=owner;
		this.sessions=sessions;
		this.wallet = wallet;
		this.instruments = instruments;
	}

	private get debt() { return this.principal + this.interest; }

	private assets() {
		return this.instruments.reduce((sum,{sim})=>{
			const {position,price}=sim.summary(this.owner);
			return sum + position.shares*price;
		},this.wallet.cash);
	}

	snapshot() {
		const assets = this.assets();
		return {frozenThrough:this.frozenThrough,principal:this.principal,interest:this.interest,debt:this.debt,due:this.due,
			lender:this.lender,liquidating:this.liquidating,bankrupt:this.bankrupt,note:this.note,
			ratio:this.debt ? assets*100/this.debt : null, equity:assets-this.debt};
	}

	buy(index:number, quantity:number, requestId:string, day:number, open:boolean):Receipt {
		const prior = this.receipts.get(requestId);
		if (prior) return prior;
		const reject = (reason:string):Receipt => {
			const r:Receipt={status:'rejected',reason,trades:[]};
			this.receipts.set(requestId,r);
			return r;
		};
		const item=this.instruments[index];
		if (!item || item.coin || !open || this.liquidating) return reject('미수 매수는 주식 거래 시간에만 가능합니다.');
		if(this.frozenThrough && day<=this.frozenThrough)return reject('미수동결 · '+this.frozenThrough+'번째 장까지 미수 제한');
		if (!Number.isSafeInteger(quantity) || quantity<1) return reject('수량을 확인하세요.');
		const free=this.wallet.cash-this.wallet.reservedCash;
		const credit=Math.min(free, this.lender, Math.floor(this.assets()-2*this.debt));
		if (credit<1) return reject('미수 한도 부족');
		// Temporarily fund the capped order, then return all unused credit.
		this.wallet.cash+=credit;
		this.lender-=credit;
		const receipt=item.sim.order({requestId:'margin-'+(++this.serial),side:'buy',type:'market',
			quantity,maxSpend:2*credit},{source:'미수'},this.owner);
		const amount=Math.floor(receipt.trades.reduce((sum,t)=>sum+t.price*t.quantity,0)/2);
		this.wallet.cash-=credit-amount;
		this.lender+=credit-amount;
		if (amount) {
			if (!this.debt) {
				this.due=this.sessions ? day+rules.term : dueDay(day);
				this.lastCharge=day;
			}
			this.principal+=amount;
			this.note='미수 매수 체결';
		}
		this.receipts.set(requestId,receipt);
		return receipt;
	}

	repay() {
		const paid=Math.min(this.debt,this.wallet.cash-this.wallet.reservedCash);
		const charge=Math.min(paid,this.interest);
		this.interest-=charge;
		this.principal-=paid-charge;
		this.wallet.cash-=paid;
		this.lender+=paid;
		if (paid) this.note=this.debt?'일부 상환':'상환 완료';
		if (!this.debt) {
			this.due=0;
			this.liquidating=false;
			for (const {sim} of this.instruments) sim.setLocked(false,this.owner);
		}
		return paid;
	}

	check(day:number, stockOpen:boolean, opening=false) {
		if(day>this.frozenThrough)this.frozenThrough=0;
		if (!this.debt || this.bankrupt) return;
		while (this.lastCharge<day) {
			this.lastCharge++;
			if (this.sessions || weekday(this.lastCharge)) this.interest+=Math.ceil(this.principal*rules.dailyBps/10000);
		}
		if (!this.liquidating) {
			const expired=day>this.due || (day===this.due && (stockOpen || opening));
			if (!expired && this.assets()*100>=this.debt*rules.minimumRatio) return;
			this.liquidating=true;
			for (const {sim} of this.instruments) {
				sim.setLocked(true,this.owner);
				sim.cancelOrders(undefined,this.owner);
			}
		}
		this.repay();
		if(this.sessions && this.debt && !this.frozenThrough)this.frozenThrough=day+1;
		for (const {sim,coin} of this.instruments) {
			if (!this.debt) break;
			if ((!stockOpen && !coin) || sim.regulation.mode) continue;
			const {player,bids}=sim.snapshot(undefined,this.owner);
			if (!player.shares || !bids.length) continue;
			// Sell only the depth needed, leaving unfilled debt for the next tick.
			let needed=this.debt, quantity=0;
			for (const level of bids) {
				const take=Math.min(player.shares-quantity,level.quantity,Math.ceil(needed/level.price));
				quantity+=take;
				needed-=take*level.price;
				if (needed<=0 || quantity===player.shares) break;
			}
			sim.order({type:'market',side:'sell',quantity,requestId:'forced-'+(++this.serial)},{source:'반대매매'},this.owner);
			this.repay();
		}
		if (this.debt && !this.instruments.some(({sim})=>sim.summary(this.owner).position.shares)) this.bankrupt=true;
		this.note=this.bankrupt?'파산 · 잔여 채무 유지':this.debt?'반대매매 진행 중':'자동 상환 완료';
	}
}
