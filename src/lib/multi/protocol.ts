import type { createSessionGame, durations } from '../engine/sessions.ts';
import { periods, type Period } from '../engine/history.ts';
import type { Command, Receipt } from '../engine/exchange.ts';

type Game=ReturnType<typeof createSessionGame>;
type Sim=Game['instruments'][number]['sim'];
export type View={index:number;period:Period};
export type Action=
	| {type:'order';index:number;command:Command;atClose?:boolean}
	| {type:'margin';index:number;quantity:number}
	| {type:'claim'|'repay'};
export type Request=Action & {seq:number;session:number;phase:string};
export type Rank={name:string;score:number;winner:boolean};
export type Settings={lengths:typeof durations;limit:number};
export type Frame={
	view:View;
	economy:ReturnType<Game['snapshot']>;
	risk:ReturnType<Game['risk']>;
	quotes:ReturnType<Sim['summary']>[];
	market:ReturnType<Sim['snapshot']>;
	openings:number[];
	history:ReturnType<Sim['orderHistory']>[];
	ranks:Rank[];
};
export function validView(view:View,size:number){
	return view && Number.isSafeInteger(view.index) && view.index>=0 && view.index<size && periods.includes(view.period);
}

// Never accept account IDs, privileged order sources or credit limits from the wire.
export function execute(game:Game,owner:string,request:Request){
	const state=game.snapshot();
	if(state.finished || state.session!==request.session || state.phase!==request.phase)return '거래 시간이 변경되었습니다. 다시 확인하세요.';
	if(request.type==='claim')return game.claim(owner)?'목표 달성':'목표 달성 조건을 확인하세요.';
	if(request.type==='repay')return game.repay(owner).toLocaleString('ko-KR')+'원 상환';
	if(request.type!=='order' && request.type!=='margin')return '지원하지 않는 요청';
	const item=Number.isSafeInteger(request.index) && game.instruments[request.index];
	if(!item)return '종목 오류';
	const {sim,name}=item;
	const requestId='remote-'+request.seq;
	let receipt:Receipt;
	if(request.type==='margin'){
		receipt=game.marginBuy(request.index,request.quantity,requestId,owner);
	}else{
		const c=request.command;
		if(!c)return '주문 오류';
		if(c.type==='cancel'){
			if(!Number.isSafeInteger(c.orderId))return '주문 번호 오류';
			receipt=sim.order({type:'cancel',orderId:c.orderId,requestId},{},owner);
			return name+' · '+(receipt.reason??'미체결 잔량 취소');
		}
		if(!['buy','sell'].includes(c.side)||!['market','limit'].includes(c.type))return '주문 오류';
		const {cash,reservedCash}=sim.summary(owner).position;
		const base={requestId,side:c.side,quantity:c.quantity};
		receipt=sim.order(c.type==='limit'?{...base,type:'limit',limitPrice:c.limitPrice}:
			{...base,type:'market',maxSpend:cash-reservedCash},{atClose:request.atClose===true},owner);
	}
	const filled=receipt.trades.reduce((sum,t)=>sum+t.quantity,0);
	const status=receipt.status==='open'?'예약 접수':receipt.status==='filled'?'체결 완료':'잔량 취소';
	return name+' · '+(receipt.reason??status)+(filled?' · '+filled+(item.coin?'개':'주')+' 체결':'');
}

export function capture(game:Game,owner:string,view:View,ranks:Rank[],prev?:Frame):Frame{
	const economy=game.snapshot();
	economy.won=game.winner===owner;
	const quotes=game.instruments.map(({sim})=>sim.summary(owner));
	return {view,economy,ranks,quotes,risk:game.risk(owner),
		openings:game.instruments.map(item=>item.opening),
		market:game.instruments[view.index].sim.snapshot(view.period,owner),
		history:game.instruments.map(({sim},i)=>prev && prev.quotes[i].revision===quotes[i].revision ? prev.history[i] : sim.orderHistory(owner))};
}

// Reliable ordered channel. Replace changed sections and append only the mutable
// tail of the selected chart, even when the oldest candle rolls off.
type Quote=Frame['quotes'][number];
type Update=[number,number,number,number,Quote['sidecar']?,Quote['regulation']?,Quote['position']?];
type Patch=Partial<Omit<Frame,'market'|'economy'>> & {
	rows?:Update[];
	market?:Omit<Frame['market'],'candles'>;
	economy?:Omit<Frame['economy'],'companies'|'news'|'report'>;
	companies?:Frame['economy']['companies'];
	news?:Frame['economy']['news'];
	report?:Frame['economy']['report'];
	tail?:Frame['market']['candles'];
	drop?:number;
};
export function diff(frame:Frame,prev?:Frame):Patch{
	const {market,economy,...rest}=frame;
	const {candles,...book}=market;
	const {news,companies,report,...clock}=economy;
	const patch:Patch={economy:clock,market:book,...rest};
	if(!prev || prev.economy.day!==economy.day)patch.companies=companies;
	if(!prev || prev.economy.news[0]!==news[0] || prev.economy.news.length!==news.length)patch.news=news;
	if(!prev || prev.economy.finished!==economy.finished)patch.report=report;
	if(prev && prev.economy.session===economy.session)delete patch.openings;
	if(prev){
		delete patch.quotes;
		let changed=false;
		patch.rows=frame.quotes.map((q,i)=>{
			const old=prev.quotes[i];
			const row:Update=[q.price,q.volume,q.elapsedTicks,q.revision];
			if(q.sidecar)row[4]=q.sidecar;
			if(q.regulation.mode||q.regulation.level)row[5]=q.regulation;
			if(old.revision!==q.revision){
				row[6]=q.position;
				changed=true;
			}
			return row;
		});
		if(!changed)delete patch.history;
	}
	const old=prev?.market.candles;
	const same=prev?.view.index===frame.view.index && prev.view.period===frame.view.period;
	const drop=same && old ? old.findIndex(c=>c.start===candles[0]?.start):-1;
	patch.drop=drop;
	patch.tail=drop<0 || !old ? candles : candles.slice(Math.max(0,old.length-drop-1));
	return patch;
}

export function restore(p:Patch,prev?:Frame):Frame{
	const {market,economy,drop,tail,companies,news,report,rows,...rest}=p;
	const {cash,reservedCash}=market!.player;
	const quotes=p.quotes??rows!.map(([price,volume,elapsedTicks,revision,sidecar,regulation,position],i)=>({
		price,volume,elapsedTicks,revision,sidecar:sidecar??null,
		regulation:regulation??{mode:null,level:null,creditBlocked:false,seconds:0,pauseSeconds:0},
		position:position??{...prev!.quotes[i].position,cash,reservedCash}
	}));
	const candles=drop===-1?tail!:[...prev!.market.candles.slice(drop,-1),...tail!];
	return {...prev,...rest,quotes,market:{...market!,candles},economy:{...economy!,
		companies:companies??prev!.economy.companies,news:news??prev!.economy.news,
		report:report===undefined?prev!.economy.report:report}} as Frame;
}
