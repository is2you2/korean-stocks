import { createFunds } from './funds.ts';
import { MarketNews } from './tape.ts';
import { Economy } from './economy.ts';
import { createMarket } from './market.ts';
import { MarginAccount } from './risk.ts';
import { defaults, type Phase } from './simulation.ts';

export const durations = { 장전:30, 장중:240, 시간외:30, 장후:60 };
export const phases = Object.keys(durations) as Phase[];
export const hz = 5;
export function validDuration(n:number) {
	return Number.isSafeInteger(n) && n>=1 && n<=3600;
}

export const cashTarget=100_000_000;
const firstDay=420; // March 1, year 2. The preceding six months use simulated trades.
const seasonDays=90;
const seasons=['봄','여름','가을','겨울'];
export function createSessionGame(seed=defaults.seed, settings=durations, limit=0) {
	let finished=false;
	if (!Number.isSafeInteger(limit) || limit<0) throw Error('Invalid session limit');
	const seconds={...settings};
	if (phases.some(key=>!validDuration(seconds[key]))) throw Error('Invalid session duration');
	const economy=new Economy(seed);
	const wallet={cash:defaults.playerCash,reservedCash:0};
	const instruments=createMarket(0,seed,wallet);
	const margin=new MarginAccount(wallet,instruments,true);
	const accounts=new Map([['player',{wallet,margin}]]);
	let winner='';
	const issued=new Set<string>();
	function join(owner:string){
		if(!owner.startsWith('guest-') || issued.has(owner) || finished || accounts.size>=16)return false;
		const wallet={cash:defaults.playerCash,reservedCash:0};
		issued.add(owner);
		for(const {sim} of instruments)sim.addTrader(owner,wallet);
		accounts.set(owner,{wallet,margin:new MarginAccount(wallet,instruments,true,owner)});
		return true;
	}
	function leave(owner:string){
		if(owner==='player'||!accounts.delete(owner))return;
		for(const {sim} of instruments)sim.retireTrader(owner);
	}
	function ranking(){
		return [...accounts].map(([owner,{wallet,margin}])=>{
			const {equity,debt}=margin.snapshot();
			if(!finished)return {owner,score:equity};
			let score=wallet.cash-debt;
			for(const {sim} of instruments){
				let shares=sim.summary(owner).position.shares;
				if(!shares)continue;
				for(const {quantity,price} of sim.scoringBids()){
					const sold=Math.min(quantity,shares);
					score+=sold*price;
					shares-=sold;
					if(!shares)break;
				}
			}
			return {owner,score};
		}).sort((a,b)=>Number(b.owner===winner)-Number(a.owner===winner)||b.score-a.score);
	}
	let state=economy.snapshot();
	let session=1, elapsed=0;
	let phase:Phase='장전';
	function advanceTo(day:number) {
		if (state.day===day) return;
		for (let d=state.day;d<day;d++) economy.advanceDay();
		state=economy.snapshot();
	}
	for(const {sim,depth} of instruments) sim.seedHistory(depth>=30 ? 3 : depth>=15 ? 2 : 1,firstDay-180);
	// Two seasons of trades at the normal simulation density, independent of
	// user-selected clock speeds so the same seed always opens the same way.
	const seasonTicks=durations.장중*hz;
	const warmup=seasonTicks*2;
	for(let tick=0;tick<warmup;tick++) {
		advanceTo(firstDay-180+Math.floor(180*tick/warmup));
		const time={phase:'장중' as const,progress:(tick%seasonTicks)/seasonTicks,day:state.day};
		instruments.forEach(({sim},i)=>sim.step(state.companies[i],time));
	}

	const funds=createFunds(instruments,seed);
	const tape=new MarketNews();
	const startDay=()=>firstDay+(session-1)*seasonDays;
	function finish() {
		finished=true;
		for (const item of instruments) {
			item.sim.expireOrders('경기 종료 취소');
			for(const owner of accounts.keys())item.sim.setLocked(true,owner);
		}
	}
	function claim(owner='player') {
		const {wallet,margin}=accounts.get(owner)!;
		if(finished || wallet.cash<cashTarget || margin.snapshot().debt ||
			instruments.some(({sim})=> {
				const {position}=sim.summary(owner);
				return position.shares || position.orders.length;
			})) return false;
		winner=owner;
		finish();
		return true;
	}

	function prepare() {
		tape.reset();
		advanceTo(startDay());
		instruments.forEach((item,i)=>{
			item.opening=item.sim.summary().price;
			item.sim.beginPre(state.companies[i],seconds.장중*hz);
		});
	}
	prepare();

	function step() {
		if (finished) return;
		if (++elapsed>=seconds[phase]*hz) {
			if (phase==='장후' && limit===session) {
				advanceTo(startDay()+seasonDays-1);
				if(![...accounts.keys()].some(owner=>claim(owner)))finish();
				return;
			}
			elapsed=0;
			phase=phases[(phases.indexOf(phase)+1)%phases.length];
			if (phase==='장전') {
				session++;
				prepare();
			}
			if (phase==='시간외') {
				for(const {coin,sim} of instruments) if(coin) sim.expireOrders('장 마감 만료');
			}
		}
		const progress=elapsed/(seconds[phase]*hz);
		const days=phase==='장전'?0:phase==='장중'?Math.floor(85*progress)
			:phase==='시간외'?85+Math.floor(2*progress):87+Math.floor(3*progress);
		advanceTo(startDay()+days);
		// Settle due loans before admitting overnight orders. Stocks may be sold
		// only after fresh opening quotes have been established.
		const period=phase==='장전'?session-1:session;
		for(const {margin} of accounts.values())margin.check(period,phase==='장중' && elapsed>0,phase==='장중' && !elapsed);
		const time={phase,progress,day:state.day};
		instruments.forEach(({sim},i)=>sim.step(state.companies[i],time));
		if(phase==='장중'){
			funds.step(state.day,session);
			if(elapsed%25===0)tape.observe(state.day,instruments.filter(i=>!i.coin).map(({id,name,sim})=>{
				const {price,volume,sidecar}=sim.summary();
				return {id,name,price,volume,halt:sidecar?.side};
			}));
		}
		for(const {margin} of accounts.values())margin.check(period,phase==='장중');
	}
	function snapshot() {
		return { finished,won:winner==='player',season:seasons[(session-1)%4],session,phase,open:phase==='장중',remaining:Math.ceil(seconds[phase]-elapsed/hz),
			fraction:elapsed/(seconds[phase]*hz),day:state.day,
			news:[...tape.articles,...state.news].sort((a,b)=>b.day-a.day).slice(0,60),
			report:finished?funds.report():null,
			companies:state.companies.map(({outlook,sentiment,pressure,attention,confusion,...financials})=>financials) };
	}
	return { instruments,join,leave,ranking,claim,step,get winner(){return winner},loanReserve:funds.reserve,snapshot,risk:(owner='player')=>accounts.get(owner)!.margin.snapshot(),
		repay:(owner='player')=>finished?0:accounts.get(owner)!.margin.repay(),
		marginBuy:(index:number,quantity:number,requestId:string,owner='player')=>accounts.get(owner)!.margin.buy(index,quantity,requestId,session,phase==='장중') };
}
