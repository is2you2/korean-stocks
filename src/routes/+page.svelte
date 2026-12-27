<script lang="ts">
	import { Room, type Packet } from '#lib/multi/room.ts';
	import { capture, diff, restore, validView, execute, type Action, type Frame, type Rank } from '#lib/multi/protocol.ts';
	import { onMount, tick } from 'svelte';
	import MarketPreview from '#lib/MarketPreview.svelte';
	import PriceChart from '#lib/PriceChart.svelte';
	import { tickSize, nextPrice } from '#lib/engine/tick.ts';
	import { rules } from '#lib/engine/risk.ts';
	import { cashTarget, createSessionGame, durations, phases, validDuration } from '#lib/engine/sessions.ts';
	import { periods, type Period } from '#lib/engine/history.ts';
	import { dateLabel } from '#lib/engine/economy.ts';
	import type { Command, Side } from '#lib/engine/exchange.ts';

	let game = createSessionGame(42);
	let sessionLimit = $state(0);
	let lengths = $state({...durations});
	let period = $state<Period>('일');
	let badTime = $derived(phases.some(key=>!validDuration(lengths[key])));
	let total = $derived(phases.reduce((sum,key)=>sum+lengths[key],0));
	const age = (ticks:number) => ticks<5 ? '방금' : ticks<300 ? Math.floor(ticks/5)+'초 전' : Math.floor(ticks/300)+'분 전';
	let risk = $state.raw(game.risk());
	let hiddenAverages = $state<number[]>([]);
	const time = (minute:number) => String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
	let seed = $state(42);
	let customSeed = $state<number | undefined>();
	let invalidSeed = $derived(customSeed !== undefined && (!Number.isInteger(customSeed) || customSeed < 0 || customSeed > 4294967295));
	let listings = $state.raw(game.instruments);
	let economy = $state.raw(game.snapshot());
	let related = $state(false);
	let index = $state(0);
	let listing = $derived(listings[index]);
	let fixed = $derived(!listing.coin && economy.phase==='시간외');
	let closing = $derived(!listing.coin && !economy.open && !fixed);
	let financials = $derived(economy.companies[index]);
	let headlines = $derived(economy.news.filter(event => !related || event.targets.includes(listing.id)));
	let sim = $derived(listing.sim);
	let unit = $derived(listing.coin ? '개' : '주');
	const increment = (value: number) => listing.coin ? 1 : tickSize(value);
	const movePrice = (value: number, direction: 1 | -1) =>
		listing.coin ? Math.max(1, value + direction) : nextPrice(value, direction);
	let market = $state.raw(game.instruments[0].sim.snapshot());
	const summarize = () => listings.map(item => item.sim.summary());
	let quotes = $state.raw(summarize());
	let manager = $state<HTMLDialogElement>();
	let showHistory = $state(false);
	let notice = $state('');
	let revision = $derived(quotes.reduce((total, quote) => total + quote.revision, 0));
	function collectOrders() {
		return listings.flatMap((item, i) => (frame?.history[i] ?? item.sim.orderHistory()).map(order => ({
			...order, i, name: item.name, unit: item.coin ? '개' : '주'
		}))).sort((a, b) => b.tick - a.tick || b.id - a.id);
	}
	let orders = $derived(revision ? collectOrders() : []);
	let pending = $derived(orders.filter(order => order.status === 'open'));
	function manageOrders() {
		showHistory = !pending.length;
		notice = '';
		manager?.showModal();
	}
	let picker = $state<HTMLDialogElement>();
	let browsing = $state(false);
	let filter = $state('전체');
	let query = $state('');
	const sectors = [...new Set(game.instruments.map(item => item.sector))];
	const filters = ['전체', '관심', '보유', '미체결'];
	const coinCount = game.instruments.filter(item=>item.coin).length;
	let sector = $state('');
	let watchSector = $state('');
	let watchQuery = $state('');
	let sortBy = $state('기본순');

	function refresh() {
		if(role==='guest'){
			room.sendHost({type:'view',view:{index,period}});
			if(awaiting)market={...market,player:quotes[index].position,lastPrice:quotes[index].price,closePrice:listings[index].opening,bids:[],asks:[],candles:[],sessionOpen:null,sidecar:quotes[index].sidecar,regulation:quotes[index].regulation};
			return;
		}
		risk = game.risk();
		market = sim.snapshot(period);
		quotes = summarize();
		if (!market.player.shares) reviewingSale = false;
	}

	function choose(i: number) {
		if (i !== index) {
			replay=undefined;
			reviewingSale = false;
			index = i;
			refresh();
			price = quotes[i].price;
			quantity = 1;
			selectedQuote = null;
			orderType = '지정가';
			side = 'buy';
			message = '';
		}
		if (picker?.open && filter === '미체결') tab = '주문';
		picker?.close();
		window.scrollTo(0, 0);
	}
	let account = $derived(market.player);
	let available = $derived(account.cash - account.reservedCash);
	let sellable = $derived(account.shares - account.reservedShares);
	let favorites = $state<string[]>([]);
	let favorite = $derived(favorites.includes(listing.id));
	const favoriteKey = (id: string) => 'korean-stocks:favorite:' + id;
	function loadMarket(nextSeed:number,preview=false) {
		seed = nextSeed;
		game = preview ? createSessionGame(seed) : createSessionGame(seed, lengths,sessionLimit);
		listings = game.instruments;
		economy = game.snapshot();
		index = 0;
		price = listings[0].opening;
		refresh();
	}
	const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
	function startGame() {
		if (started) {
			phase = 'playing';
			return;
		}
		if (invalidSeed || badTime) return;
		if (sessionLimit || (customSeed ?? initialSeed) !== seed || phases.some(key=>lengths[key]!==durations[key])) loadMarket(customSeed ?? initialSeed);
		choose(previewIndex);
		started = true;
		phase = 'playing';
		window.scrollTo(0,0);
	}
	onMount(() => {
		initialSeed=randomSeed();
		loadMarket(initialSeed);
		try { favorites = listings.filter(item => localStorage.getItem(favoriteKey(item.id)) === 'true').map(item => item.id); }
		catch { /* Storage may be unavailable inside an iframe. */ }
	});
	function toggleFavorite() {
		const id = listing.id;
		const added = !favorite;
		favorites = added ? [...favorites,id] : favorites.filter(key => key !== id);
		try { localStorage.setItem(favoriteKey(id), String(added)); }
		catch { message = '관심 종목은 이번 세션에서만 유지됩니다.'; }
	}
	let holdings = $derived(quotes.flatMap(({price,position},i) => {
		if (!position.shares) return [];
		const {shares,averagePrice,reservedShares} = position;
		return [{i,price,shares,averagePrice,available:shares-reservedShares,
			value:price*shares,profit:(price-averagePrice)*shares,rate:(price/averagePrice-1)*100}];
	}));
	let watchIds = $derived(favorites.length ? favorites : holdings.map(({i})=>listings[i].id));
	let showingHoldings = $derived(!favorites.length && watchIds.length>0);
	let results = $derived(listings.map((item,i)=>({...item,i})).filter(item => {
		const position = quotes[item.i].position;
		return (!sector || item.sector===sector) && item.name.includes(query.trim()) && (filter==='전체' || filter===item.sector ||
			(filter==='관심' && watchIds.includes(item.id)) || (filter==='보유' && position.shares>0) ||
			(filter==='미체결' && position.orders.length>0));
	}));

	let onlyFavorites = $state(false);
	let watchRows = $derived.by(()=>{
		const rows = listings.map((item,i)=>({
			...item,i,price:quotes[i].price,volume:quotes[i].volume,
			change:(quotes[i].price/item.opening-1)*100
		})).filter(item=>(!onlyFavorites || watchIds.includes(item.id)) &&
			(!watchSector || watchSector===item.sector) && item.name.includes(watchQuery.trim()));
		if (sortBy==='상승률순') rows.sort((a,b)=>b.change-a.change);
		if (sortBy==='하락률순') rows.sort((a,b)=>a.change-b.change);
		if (sortBy==='거래량순') rows.sort((a,b)=>b.volume-a.volume);
		return rows;
	});
	let portfolio = $state<HTMLDialogElement>();
	let sellPanel = $state<HTMLElement>();
	let replay = $state<{name:string;fund:string;day:number;side:string;price:number;quantity:number}>();
	let chartPanel = $state<HTMLDivElement>();
	async function inspectFill(fill:NonNullable<typeof replay>){
		period='일';
		chartFor(listings.find(item=>item.name===fill.name)!.id);
		refresh();
		replay=fill;
		await tick();
		chartPanel?.scrollIntoView({block:'center'});
	}
	let reviewingSale = $state(false);
	const signed = (n:number) => (n>0?'+':'')+won(n);
	function chartFor(id: string) {
		const i = listings.findIndex(item=>item.id===id);
		if (i<0) return;
		choose(i);
		switchTab('차트');
	}
	async function sellHolding(i:number) {
		portfolio?.close();
		choose(i);
		selectedQuote = null;
		orderType = '지정가';
		quantity = 1;
		message = sellable ? listing.name+' 매도 · 수량을 확인하세요.' : '매도 가능한 잔량이 없습니다.';
		prepareOrder('sell');
		reviewingSale = true;
		await tick();
		if (sellPanel?.offsetWidth) sellPanel.scrollIntoView({block:'center'});
	}

	const tabs = ['차트', '호가', '주문', '뉴스', '종목'] as const;
	let tab = $state<typeof tabs[number]>('차트');
	let side = $state<Side>('buy');
	let selectedQuote = $state<number | null>(null);

	function switchTab(next: typeof tabs[number]) {
		tab = next;
		window.scrollTo(0, 0);
	}

	function selectLimit(value:number){
		orderType='지정가';
		price=value;
		selectedQuote=value;
		message='';
	}

	function prepareOrder(direction: Side) {
		reviewingSale = false;
		side = direction;
		if (limit) price = selectedQuote ?? market.lastPrice ?? price;
		selectedQuote = null;
		switchTab('주문');
	}

	let quantity = $state(1);
	let price = $state(game.instruments[0].opening);
	let orderType = $state<'지정가'|'조건부지정가'|'시장가'>('지정가');
	let limit = $derived(orderType!=='시장가');
	let atClose = $derived(orderType==='조건부지정가' && !fixed && !listing.coin);
	let sales = $derived.by(()=>{
		const levels=new Map<number,number>();
		for (const {side,price,remaining} of account.orders) {
			if(side==='sell' && price>0) levels.set(price,(levels.get(price)??0)+remaining);
		}
		return [...levels].sort(([a],[b])=>a-b);
	});
	let phase = $state<'menu' | 'playing'>('menu');
	let started = $state(false);
	let finished = $derived(economy.finished);
	let invalid = $derived(!fixed && limit && (!Number.isSafeInteger(price) || price < 1 || price % increment(price) !== 0));
	let paused = $state(false);
	let message = $state('');
	let serial = 0;
	const won = (n:number) => n.toLocaleString('ko-KR');

	$effect(() => {
		if (phase === 'menu' || role==='guest' || finished || disconnected) return;
		let last = performance.now(), elapsed = 0;
		const timer = setInterval(() => {
			const now = performance.now();
			if (!paused && !document.hidden) {
				elapsed += now - last;
				let count = 0;
				while (elapsed >= 200 && count < 5) {
					game.step();
					elapsed -= 200;
					count++;
				}
				if (count) {
					const next = game.snapshot();
					if (next.phase!==economy.phase) {
						message='';
						selectedQuote=null;
						if (!listing.coin && next.phase==='장후') {
							orderType='지정가';
							price=sim.summary().price;
						}
					}
					if (next.session !== economy.session) listings = game.instruments.map(item => ({ ...item }));
					economy = next;
					refresh();
				}
			}
			last = now;
		}, 50);
		return () => clearInterval(timer);
	});

	function submit(side: Side, mode: 'normal'|'margin' = 'normal') {
		if (finished || blocked || risk.liquidating) return;
		const requestId = String(++serial);
		const command:Command=fixed ? {requestId,side,quantity,type:'limit',limitPrice:market.closePrice}
			: limit ? {requestId,side,quantity,type:'limit',limitPrice:price}
			: {requestId,side,quantity,type:'market',maxSpend:available};
		if(role==='guest')return request(mode==='margin'?{type:'margin',index,quantity}:{type:'order',index,command,atClose});
		const result=mode==='margin'?game.marginBuy(index,quantity,requestId):sim.order(command,{atClose});
		refresh();
		const filled = result.trades.reduce((sum,t)=>sum+t.quantity,0);
		const action = side === 'buy' ? '매수' : '매도';
		if (market.regulation.mode==='VI' && result.status==='open'){
			message='VI 단일가 접수 · '+action+' '+won(quantity)+unit;
		} else if (closing && result.status === 'open') {
			message='다음 개장 예약 · '+action+' '+won(quantity)+unit;
		} else if (result.status === 'open') {
			const partial = filled ? won(filled) + unit + ' 부분 체결 · ' : '';
			message = partial + action + ' 예약 접수 · ' + won(fixed?market.closePrice:price) + '원 × ' + won(result.remaining!) + unit;
		} else if (result.status === 'rejected') {
			message = result.reason ?? '주문 거절';
		} else {
			message = action + ' ' + won(filled) + unit + ' 체결' +
				(result.remaining ? ' · ' + won(result.remaining) + unit + ' 취소' : '') +
				(result.reason ? ' · ' + result.reason : '');
		}
	}
	function cancel(orderId: number, i = index) {
		if(role==='guest')return request({type:'order',index:i,command:{type:'cancel',orderId,requestId:''}});
		const item = listings[i];
		const result = item.sim.order({requestId:String(++serial),type:'cancel',orderId});
		notice = item.name + ' · ' + (result.reason ?? '미체결 잔량을 취소했습니다.');
		if (i === index) message = notice;
		refresh();
	}
	let previewIndex=$state(1);
	let initialSeed=$state(42);
	$effect(()=>{
		const target=customSeed ?? initialSeed;
		if(role==='guest'||started || invalidSeed || target===seed)return;
		const timer=setTimeout(()=>loadMarket(target,true),350);
		return ()=>clearTimeout(timer);
	});
	let room:Room;
	let role=$state<'solo'|'host'|'guest'>('solo');
	let ready=$state(false);
	let connecting=$state(false);
	let invitation=$state('');
	let inviteDialog=$state<HTMLDialogElement>();
	let qrImage=$state<string|null>();
	let copyNote=$state('');
	let disconnected=$state(false);
	let canInvite=$derived(role==='host' && !!invitation && !disconnected && !finished);
	$effect(()=>{
		qrImage=undefined;
		if(!canInvite){
			inviteDialog?.close();
			return;
		}
		let active=true;
		room.invitationQr(invitation).then(
			url=>{if(active)qrImage=url},
			()=>{if(active)qrImage=null}
		);
		return ()=>{active=false};
	});
	let networkNote=$state('');
	let people=$state<string[]>([]);
	let selfIndex=$state(0);
	let ranks=$state.raw<Rank[]>([]);
	let frame=$state.raw<Frame>();
	let countdown=$state(0);
	let resumeTimer:number|undefined;
	let manual=$state(false);
	let chatOpen=$state(false);
	let hidden=false;
	let nextOwner=0;
	const owners=new Map<string,string>();
	let lastRanking=0;
	let finalSent=false;
	let awaiting=$derived(role==='guest' && (frame?.view.index!==index || frame?.view.period!==period));
	let blocked=$derived(paused || awaiting || disconnected || chatOpen);
	function lobby(){
		people=[room.name('player'),...[...owners.keys()].map(id=>room.name(id))];
		let self=0;
		for(const id of owners.keys()){
			room.send(id,{type:'lobby',names:people,self:++self,settings:{lengths:{...lengths},limit:sessionLimit}});
		}
	}
	function attach(id:string){
		if(role!=='host')return;
		const owner='guest-'+(++nextOwner);
		if(started && !game.join(owner)){
			room.send(id,{type:'reply',message:'이미 종료된 경기입니다.'});
			return;
		}
		owners.set(id,owner);
		lobby();
		room.send(id,{type:'pause',paused,count:countdown});
		if(started)sync(true);
	}
	function sync(force=false,target?:string){
		if(role!=='host'||!started||disconnected)return;
		const now=Date.now();
		const done=game.snapshot().finished;
		if(finalSent && !target && [...room.peers.values()].every(p=>p.last?.economy.finished))return;
		if(done && !finalSent){
			finalSent=true;
			target=undefined;
			economy=game.snapshot();
			refresh();
			force=true;
		}
		if(force||now-lastRanking>=1000){
			lastRanking=now;
			const names=new Map([['player',room.name('player')],...[...owners].map(([id,o])=>[o,room.name(id)] as const)]);
			ranks=game.ranking().map(({owner,score})=>({name:names.get(owner)??'참가자',score,winner:owner===game.winner}));
		}
		for(const [id,owner] of owners){
			if(target && id!==target)continue;
			const peer=room.peers.get(id);
			if(!peer || !peer.channel || peer.channel.bufferedAmount>128000)continue;
			if(!force && peer.last && (done ? peer.last.economy.finished : paused))continue;
			const next=capture(game,owner,peer.view,ranks,peer.last);
			if(room.send(id,{type:'state',patch:diff(next,peer.last)}))peer.last=next;
		}
	}
	function receive(id:string,p:Packet){
		if(role==='guest'){
			if(p.type==='lobby'){
				people=p.names;
				selfIndex=p.self;
				lengths=p.settings.lengths;
				sessionLimit=p.settings.limit;
				networkNote='';
			}
			if(p.type==='pause'){
				paused=p.paused;
				countdown=p.count;
				if(paused)closeDialogs();
			}
			if(p.type==='reply'){message=notice=p.message;if(!started)networkNote=p.message}
			if(p.type!=='state')return;
			const next=restore(p.patch,frame);
			const first=!started;
			if(first){
				started=true;
				phase='playing';
				index=next.view.index;
				period=next.view.period;
				window.scrollTo(0,0);
			}
			if(first || economy.session!==next.economy.session)
				listings=listings.map((item,i)=>({...item,opening:next.openings[i]}));
			if(economy.phase!==next.economy.phase)selectedQuote=null;
			frame=next;
			risk=next.risk;
			economy=next.economy;
			quotes=next.quotes;
			ranks=next.ranks;
			if(!awaiting){
				market=next.market;
				if(first)price=quotes[index].price;
				if(!market.player.shares)reviewingSale=false;
			}
			return;
		}
		if(role!=='host'||!started)return;
		const peer=room.peers.get(id),owner=owners.get(id);
		if(!peer||!owner)return;
		if(p.type==='view' && validView(p.view,listings.length)){
			peer.view={index:p.view.index,period:p.view.period};
			peer.last=undefined;
			sync(false,id);
		}
		if(p.type==='action' && p.request && Number.isSafeInteger(p.request.seq) && p.request.seq>peer.seq){
			peer.seq=p.request.seq;
			const result=paused||document.hidden?'시장이 일시정지 상태입니다.':execute(game,owner,p.request);
			room.send(id,{type:'reply',message:result});
			refresh();
			sync(false,id);
		}
	}
	function request(action:Action){
		if(blocked||finished)return;
		message='요청 처리 중…';
		room.sendHost({type:'action',request:{...action,seq:++serial,phase:economy.phase,session:economy.session}});
	}
	function closeDialogs(){
		for(const dialog of [manager,picker,portfolio,inviteDialog])if(dialog?.open)dialog.close();
	}
	function pauseRoom(){
		if(role!=='host'||!started||finished||disconnected)return;
		clearInterval(resumeTimer);
		paused=true;
		closeDialogs();
		countdown=manual||hidden?0:3;
		const notify=()=>room.broadcast({type:'pause',paused,count:countdown});
		notify();
		if(countdown)resumeTimer=window.setInterval(()=>{
			if(--countdown===0){
				clearInterval(resumeTimer);
				paused=false;
			}
			notify();
		},1000);
	}
	function visibility(){
		const next=document.hidden || !document.hasFocus();
		if(hidden===next)return;
		hidden=next;
		pauseRoom();
	}
	async function enter(guest=false){
		if(connecting||started)return;
		connecting=true;
		networkNote='';
		role=guest?'guest':'host';
		try{
			invitation=await room.enter(guest);
			if(!guest)lobby();
		}catch(error){
			networkNote='연결 실패 · '+String(error);
			role=guest?'guest':'solo';
		}finally{connecting=false}
	}
	function launch(){
		if(connecting||started||role!=='host')return;
		startGame();
		for(const owner of owners.values())game.join(owner);
		hidden=document.hidden;
		lobby();
		sync(true);
		if(hidden)pauseRoom();
	}
	function leaveRoom(){
		if(!disconnected && !window.confirm(role==='host'?'모든 참가자의 경기를 종료할까요?':'방을 나가면 현재 계좌로 돌아올 수 없습니다. 나갈까요?'))return;
		room.dispose();
		location.replace(location.pathname);
	}
	async function copyInvite(){
		copyNote='';
		let feedback:string;
		try{
			await navigator.clipboard.writeText(invitation);
			feedback='초대 링크를 복사했습니다.';
		}catch{
			feedback='자동 복사에 실패했습니다. 초대 링크를 길게 누르거나 우클릭해 복사하세요.';
		}
		if(!await room.showToast(feedback))copyNote=feedback;
	}
	onMount(()=>{
		const guest=new URLSearchParams(location.search).get('participant')==='1';
		room=new Room({
			connected:attach,receive,profile:lobby,
			overlay(open){
				chatOpen=open;
				if(open && document.activeElement instanceof HTMLElement)document.activeElement.blur();
			},
			left(id){
				const owner=owners.get(id);
				owners.delete(id);
				if(owner && started && !finished)game.leave(owner);
				lobby();
				if(started && !finished)sync(true);
			},
			error(reason){networkNote=reason},
			closed(reason){
				if(!reason)return;
				disconnected=true;
				closeDialogs();
				paused=true;
				clearInterval(resumeTimer);
				networkNote=reason;
			}
		});
		if(guest)role='guest';
		if(window.parent!==window){
			room.connect(guest).then(()=>{
				ready=true;
				if(guest)void enter(true);
			}).catch(error=>networkNote=String(error));
		}else if(guest)networkNote='엠버 초대 링크로 접속해 주세요.';
		const interval=window.setInterval(()=>sync(),400);
		const dispose=()=>room.dispose();
		document.addEventListener('visibilitychange',visibility);
		window.addEventListener('blur',visibility);
		window.addEventListener('focus',visibility);
		window.addEventListener('pagehide',dispose);
		return ()=>{
			document.removeEventListener('visibilitychange',visibility);
			window.removeEventListener('blur',visibility);
			window.removeEventListener('focus',visibility);
			window.removeEventListener('pagehide',dispose);
			clearInterval(interval);
			clearInterval(resumeTimer);
			dispose();
		};
	});
</script>

<svelte:head><title>가상 거래소 · {listing.name}</title></svelte:head>
{#snippet inviteContent()}
	<div class="inviteContent">
		{#if qrImage}
			<button type="button" class="qrCopy" aria-label="QR 코드의 초대 링크 복사" title="QR 코드의 초대 링크 복사"
				onclick={copyInvite}>
				<img src={qrImage} alt="멀티플레이 초대 QR 코드" width="320" height="320" onerror={()=>qrImage=null}/>
			</button>
			<small>QR 코드를 누르면 초대 링크가 복사됩니다.</small>
		{:else if qrImage===null}
			<small>QR 코드를 표시할 수 없습니다. 아래 링크를 공유하세요.</small>
		{:else}
			<small>초대 QR 코드 생성 중…</small>
		{/if}
		<a href={invitation} target="_blank" rel="noreferrer">{invitation}</a>
		<button onclick={copyInvite}>초대 링크 복사</button>
		{#if copyNote}<small role="status">{copyNote}</small>{/if}
	</div>
{/snippet}
<main>
	{#if role!=='solo'}
		<section class="network" class:lobby={!started}>
			{#if !started}<h1>가상 거래소 <small>대기실</small></h1>{/if}
			<div class="roomHead">
				<strong>멀티플레이 · {role==='host'?'호스트':'참가자'} · 현재 {people.length}명{people.length>=16?' · 정원 마감':''}</strong>
				{#if canInvite && started}
					<button aria-haspopup="dialog" onclick={()=>{copyNote='';inviteDialog?.showModal()}}>참가자 초대</button>
				{/if}
				{#if !connecting && !disconnected && people.length}<button onclick={()=>room.chat()}>채팅</button>{/if}
				<button onclick={leaveRoom}>{disconnected?'메인 메뉴':role==='host'?'방 종료':'나가기'}</button>
			</div>
			{#if canInvite && started}
				<dialog bind:this={inviteDialog} aria-label="참가자 초대">
					<div class="pair"><strong>참가자 초대</strong><button onclick={()=>inviteDialog?.close()}>닫기</button></div>
					{@render inviteContent()}
				</dialog>
			{/if}
			{#if !started}
				<p>{connecting?'연결 중…':role==='guest'?'호스트의 경기 시작을 기다리고 있습니다.':'QR 코드나 초대 링크를 공유한 뒤 경기를 시작하세요.'}</p>
				{#if canInvite}{@render inviteContent()}{/if}
				<div class="roster">
					{#each people as name,i}
						<span class:current={i===selfIndex}>{i===0?'★ ':''}{name}{i===selfIndex?' (나)':''}</span>
					{/each}
				</div>
				<div class="capital">
					<div><small>참가자별 시작 자금</small><strong>500만 원</strong></div>
					<div><small>목표 순현금</small><strong>1억 원</strong></div>
				</div>
				<p class="explain">{sessionLimit?sessionLimit+'회':'무제한'} · 한 계절 {time(total)} · 종료 순위는 현금에서 채무를 빼고 마지막 정규장 봇 매수 호가로 매도 가능한 금액을 더합니다. 잔량은 0원, 코인은 종료 시점 호가를 적용합니다.</p>
				<small>연결 종료 시 예약은 취소됩니다. 다시 참가하면 새 계좌로 시작합니다.</small>
				{#if role==='host'}<button class="sell" disabled={connecting||disconnected} onclick={launch}>멀티플레이 · 경기 시작</button>{/if}
			{:else}
				<details open={finished}><summary>{finished?'최종 순위':'실시간 순자산 순위'} · {ranks.length}명</summary>
					{#each ranks as rank,i}<p>{i+1}위 · {rank.name} {rank.winner?'목표 달성':''} · {won(rank.score)}원</p>{/each}
				</details>
			{/if}
			{#if role==='guest' && ready && !connecting && !disconnected && !people.length && networkNote}
				<button onclick={()=>enter(true)}>참가 다시 시도</button>
			{/if}
			{#if networkNote}<p role="status">{networkNote}</p>{/if}
			{#if started && paused}<strong class="pauseBanner" role="status">{disconnected?'연결 종료':countdown?'시장 재개까지 '+countdown+'초':'호스트가 시장을 일시정지했습니다.'}</strong>{/if}
		</section>
	{/if}
	{#if phase==='menu' && role!=='solo'}
		<!-- Lobby above replaces the local seed preview. -->
	{:else if phase === 'menu'}
		<section class="menu">
			<div class="overview">
				<div class="menuTitle">
					<h1>가상 거래소</h1>
					<small>주식 {listings.length-coinCount}종 · 코인 {coinCount}종</small>
				</div>
				<MarketPreview {listings} bind:chosen={previewIndex} current={started?index:null}/>
			</div>
			<div class="setup">
			<h2>{!started?'새 경기':'진행 중인 경기'}</h2>
			<div class="capital">
				<div><small>{!started?'시작 자금':'보유 현금'}</small><strong>{won(account.cash)}원</strong></div>
				<div><small>목표 순현금</small><strong>1억 원</strong></div>
			</div>
			<p>보유 자산 매도와 채무 상환 후 목표를 확정합니다.</p>
			{#if !started}
				<select aria-label="경기 길이" bind:value={sessionLimit}>
					<option value={0}>자유 시장 · 무제한</option>
					{#each [1,2,3,4,5,10] as n}
						<option value={n}>{n}회 · {n*3}개월 {badTime?'':'· '+time(total*n)}</option>
					{/each}
				</select>
				<details class="settings">
					<summary>거래 시간 설정 · 계절당 {badTime?'—':time(total)}</summary>
					<div class="durations">
						{#each phases as key}
							<label>{key} (초)<input type="number" min="1" max="3600" bind:value={lengths[key]}/></label>
						{/each}
					</div>
					{#if badTime}<p>각 구간에 1~3600 사이의 정수를 입력하세요.</p>{/if}
					<button onclick={()=>lengths={...durations}}>기본 시간 복원</button>
				</details>
				<details>
					<summary>경기 시드 설정</summary>
					<label>재현할 시드 (선택)
						<input type="number" min="0" max="4294967295" placeholder="무작위" bind:value={customSeed}/>
					</label>
					{#if invalidSeed}<p>0부터 4294967295까지 정수를 입력하세요.</p>{/if}
				</details>
			{:else}
				<small>경기 시드 {seed}</small>
			{/if}
			<button class="sell" disabled={invalidSeed || badTime} onclick={startGame}>
				싱글플레이 · {!started ? '게임 시작' : '이어하기'}
			</button>
			{#if started}
				<button onclick={()=>{if (window.confirm('현재 경기와 거래 내역을 지우고 새 경기를 준비할까요?')) window.location.reload()}}>새 경기 준비</button>
			{/if}
			{#if !started}
				<button disabled={!ready||badTime||invalidSeed||connecting} onclick={()=>enter()}>멀티플레이 · 방 만들기</button>
				{#if !ready}<small>멀티플레이는 엠버의 모듈 메뉴에서 가상 거래소를 열어 시작하세요.</small>{/if}
				{#if networkNote}<p>{networkNote}</p>{/if}
			{/if}
			<p>{!started ? '장전 예약부터 시작합니다. 한 계절은 가상 3개월입니다.' : '메인 메뉴에서는 시장이 멈춥니다.'}</p>
			</div>
		</section>
	{:else}
	<div>
	<header><strong>가상 거래소</strong>
		<button aria-haspopup="dialog" onclick={()=>portfolio?.showModal()}>보유 종목</button>
		<button class="manage" aria-haspopup="dialog" onclick={manageOrders}>주문 관리 <strong>{pending.length}</strong></button>
		{#if role==='solo'}
			{#if !finished}<button onclick={()=>paused=!paused}>{paused?'시장 재개':'시장 일시정지'}</button>{/if}
			<button onclick={()=>phase='menu'}>메인 메뉴</button>
		{:else if role==='host' && !finished}
			<button disabled={disconnected||!!countdown} onclick={()=>{manual=!manual;pauseRoom()}}>{manual?'시장 재개':'시장 일시정지'}</button>
		{/if}
	</header>
	{#if finished}
		<section class="session">
			<strong>{economy.won?'목표 달성':'경기 종료'} · {economy.session}회</strong>
			<h2>평가 순자산 {won(risk.equity)}원</h2>
			<p>현금 {won(account.cash)}원 · 보유 평가액 {won(risk.equity-account.cash+risk.debt)}원 · 채무 {won(risk.debt)}원</p>
			<small>마지막 체결가 기준 · 미체결 주문 취소 완료</small>
			{#if economy.report}
				<div class="report">
					<h2>시장 결산 · 독립 투자자</h2>
					<p>투자자별 최근 체결 80건입니다. 체결을 누르면 해당 종목의 일봉으로 이동합니다.</p>
					{#each economy.report as fund}
						<details>
							<summary>{fund.name} · {fund.status} · {signed(Math.round((fund.equity/fund.initial-1)*10000)/100)}% · 체결 {won(fund.trades)}건</summary>
							<p>초기 자금 {won(fund.initial)}원 · 순자산 {won(fund.equity)}원 · 채무 {won(fund.debt)}원</p>
							<p>누적 거래대금 {won(fund.turnover)}원 · 반대매매 {fund.liquidations}회</p>
							<div class="feed">
								{#each fund.fills as fill}
									<button class="fill" onclick={()=>inspectFill({...fill,fund:fund.name})}>{dateLabel(fill.day)} · {fill.name} {fill.side} {won(fill.quantity)}주 × {won(fill.price)}원 ›</button>
								{/each}
							</div>
						</details>
					{/each}
				</div>
			{/if}
		</section>
	{:else}
	<div class="session">
		<div class="pair">
			<strong>제{economy.session}회{sessionLimit?'/'+sessionLimit:''} · {dateLabel(economy.day)} · {economy.season}</strong>
			<strong>{paused?'정지':economy.phase} {time(economy.remaining)}</strong>
		</div>
		<div class="goal">
			<span>순현금 {won(account.cash-risk.debt)}원 / 목표 1억 원</span>
			<progress aria-label="순현금 목표" max={cashTarget} value={Math.max(0,account.cash-risk.debt)}></progress>
			{#if account.cash-risk.debt>=cashTarget}
				{#if holdings.length || pending.length || risk.debt}
					<small>보유 자산 매도, 예약 취소, 채무 상환 후 목표를 확정하세요.</small>
				{:else}
					<button disabled={blocked} onclick={()=>{if(role==='guest')return request({type:'claim'});game.claim();economy=game.snapshot();refresh();sync(true)}}>목표 달성 확정</button>
				{/if}
			{/if}
		</div>
		<div class="timeline">
			{#each phases as key,i}
				<div class:current={key===economy.phase}>
					{key}
					<div style:width={(i<phases.indexOf(economy.phase)?100:key===economy.phase?economy.fraction*100:0)+'%'}></div>
				</div>
			{/each}
		</div>
		<small>{listing.coin?'코인 24시간 거래 · 주식 휴장 중 참여 증가':economy.phase==='장전'?'개장 주문 접수 중 · 시가에 일괄 체결':fixed?'시간외 종가 거래 · 잔량은 종료 시 취소':closing?'다음 장 주문 접수 중 · 실적과 뉴스를 확인하세요.':'정규장 · 실시간 거래'}</small>
	</div>
	{/if}
	{#if risk.debt || risk.note}
		<p class="risk" role="status">{risk.note} · 채무 {won(risk.debt)}원
			{#if risk.debt} · 제{risk.due}회 개장 시 상환
				<button disabled={finished || blocked || !available} onclick={()=>{if(role==='guest')return request({type:'repay'});game.repay();refresh()}}>가용 현금으로 상환</button>
			{/if}
		</p>
	{/if}
	<div class="instrument">
			<button class="pick" aria-haspopup="dialog" onclick={()=>{filter='전체';sector='';query='';browsing=true;picker?.showModal()}}>{listing.name} ▾</button>
			<b aria-label="현재가">{won(market.lastPrice ?? 0)}원</b>
				<button class="favorite" aria-pressed={favorite} onclick={toggleFavorite}>
					{favorite ? '★ 관심 종목 해제' : '☆ 관심 종목 추가'}
				</button>
	</div>
	<div class="stats">
		{#if market.regulation.mode}
			<strong class="halt">{market.regulation.mode==='VI'?'VI · 단일가 체결까지':'거래정지 · 취소만 가능'} {market.regulation.pauseSeconds}초</strong>
		{/if}
		{#if market.regulation.level}
			<strong class="halt">{market.regulation.level} · {market.regulation.level==='투자위험'?'장 마감까지':market.regulation.seconds+'초'}{market.regulation.creditBlocked?' 미수 제한':''}</strong>
		{/if}
		{#if market.sidecar}
			<strong class="halt" role="status">{market.sidecar.side==='buy'?'매수':'매도'} 사이드카 · 신규 주문 제한 {market.sidecar.remaining}초</strong>
		{/if}
		<span>직전 종가 {won(listing.opening)}원</span>
		{#if market.sessionOpen}<span>시가 {won(market.sessionOpen)}원</span>{/if}
		<span>거래량 {won(quotes[index].volume)}{unit}</span>
		<span>마지막 체결 {age(quotes[index].elapsedTicks)}</span>
	</div>
	<dialog bind:this={portfolio} aria-label="보유 종목">
		<div class="pair"><strong>보유 종목 {holdings.length}개</strong><button class="close" onclick={()=>portfolio?.close()}>닫기</button></div>
		<p>평가금액 {won(holdings.reduce((total,h)=>total+h.value,0))}원</p>
		<p>평가손익 {signed(Math.round(holdings.reduce((total,h)=>total+h.profit,0)))}원 · 현재가 기준</p>
		{#each holdings as h (h.i)}
			{@const item = listings[h.i]}
			{@const suffix = item.coin?'개':'주'}
			<button class="holding" onclick={()=>sellHolding(h.i)}>
				<strong>{item.name} · {won(h.shares)}{suffix}</strong>
				<strong class:up={h.rate>0} class:down={h.rate<0}>{h.rate>0?'+':''}{h.rate.toFixed(2)}%</strong>
				<span>평균 매수가 {h.averagePrice.toLocaleString('ko-KR',{maximumFractionDigits:2})}원</span>
				<span>현재가 {won(h.price)}원</span>
				<span>평가손익 {signed(Math.round(h.profit))}원</span>
				<span>매도 가능 {won(h.available)}{suffix} ›</span>
			</button>
		{:else}
			<p>보유한 종목이 없습니다.</p>
		{/each}
		{#if holdings.length}<small>종목을 선택하면 매도 주문 화면으로 이동합니다.</small>{/if}
	</dialog>
	<dialog bind:this={manager} aria-label="주문 관리">
		<div class="pair"><strong>주문 관리</strong><button class="close" onclick={()=>manager?.close()}>닫기</button></div>
		<div class="pair modes">
			<button aria-pressed={!showHistory} class:active={!showHistory} onclick={()=>showHistory=false}>예약 {pending.length}건</button>
			<button aria-pressed={showHistory} class:active={showHistory} onclick={()=>showHistory=true}>체결·취소 내역</button>
		</div>
		<p>전체 종목 · 매수 예약금 {won(account.reservedCash)}원</p>
		<p role="status">{notice}</p>
		{#each (showHistory ? orders.filter(o=>o.status!=='open') : pending) as order (order.i + '-' + order.id)}
			{@const left = order.quantity - order.filled}
			<article>
				<div class="pair">
					<strong>{order.name} <span class:up={order.side==='buy'} class:down={order.side==='sell'}>{order.side==='buy'?'매수':'매도'}</span></strong>
					<small>{order.status==='open' ? (order.filled?'부분 체결':'예약 대기') : (order.status==='filled'?'체결 완료':order.filled?'잔량 취소':'취소 완료')}</small>
				</div>
				<p>{order.atClose?'조건부지정가 · ':''}{order.price===null?'시장가':won(order.price)+'원'} × {won(order.quantity)}{order.unit}</p>
				{#if order.source || order.waiting || order.note}
					<p>{order.source ?? ''} {order.waiting ? order.waiting+' 대기' : ''} {order.note ?? ''}</p>
				{/if}
				{#if order.filled}<p>체결 {won(order.filled)}{order.unit} · 총 {won(order.value)}원</p>{/if}
				{#if order.status==='open'}
					<div class="pair">
						<small>잔량 {won(left)}{order.unit} · 현재가 {won(quotes[order.i].price)}원</small>
						<button class="close" disabled={blocked} onclick={()=>cancel(order.id,order.i)}>예약 취소</button>
					</div>
				{:else if left}
					<small>취소 {won(left)}{order.unit}</small>
				{/if}
			</article>
		{:else}
			<p>{showHistory?'체결·취소 내역이 없습니다.':'대기 중인 예약이 없습니다.'}</p>
		{/each}
	</dialog>
	<dialog bind:this={picker} aria-label="종목 목록" onclose={()=>browsing=false}>
		{#if browsing}
		<div class="pair"><strong>종목 목록</strong><button class="close" onclick={()=>picker?.close()}>닫기</button></div>
		<input type="search" aria-label="종목명 검색" placeholder="종목명 검색" bind:value={query}/>
		<div class="filters">
			{#each filters as item}
				<button class:active={filter===item} onclick={()=>filter=item}>{item}</button>
			{/each}
		</div>
		<select aria-label="종목 목록 산업군" bind:value={sector}>
			<option value="">모든 산업군</option>
			{#each sectors as name}<option>{name}</option>{/each}
		</select>
		{#if filter==='관심' && showingHoldings}<small>관심 종목이 없어 보유 종목을 표시합니다.</small>{/if}
		<p>{results.length}종목 · 현재가 · 직전 종가 대비 등락률</p>
		{#each results as item (item.id)}
			{@const quote = quotes[item.i]}
			{@const change = (quote.price/item.opening - 1)*100}
			<button class="listing" class:active={item.i===index} onclick={()=>choose(item.i)}>
				<strong>{#if quotes[item.i].regulation.mode || quotes[item.i].regulation.level}<small class="halt">{quotes[item.i].regulation.mode ?? quotes[item.i].regulation.level} </small>{/if}{#if quotes[item.i].sidecar}<small class="halt">{quotes[item.i].sidecar?.side==='buy'?'매수':'매도'} 사이드카 </small>{/if}{favorites.includes(item.id)?'★ ':''}{item.name}</strong>
				<strong>{won(quote.price)}원</strong>
				<small>{item.sector} · {quote.position.shares}{item.coin?'개':'주'} · 미체결 {quote.position.orders.length}</small>
				<span class:up={change>0} class:down={change<0}>{change>0?'+':''}{change.toFixed(2)}%</span>
			</button>
		{:else}
			<p>조건에 맞는 종목이 없습니다.</p>
		{/each}
		{/if}
	</dialog>
	<nav class="mobile tabs" aria-label="거래 화면">
		{#each tabs as item}
			<button aria-pressed={tab===item} onclick={()=>switchTab(item)}>{item}</button>
		{/each}
	</nav>
	<button class="headline mobile" onclick={()=>chartFor(economy.news[0].targets[0])}>
		<strong>{dateLabel(economy.day)}</strong>
		<span>{economy.news[0]?.headline ?? '공개된 소식이 없습니다.'}</span>
	</button>
	<div class="grid">
		<section class="market" class:hiddenMobile={tab==='주문' || tab==='종목'}>
			<div bind:this={chartPanel} class="chartPanel" class:hiddenMobile={tab!=='차트'}>
			{#key listing.id}
				<div class="periods">
					{#each periods as key}
						<button class:active={key===period} aria-pressed={key===period} onclick={()=>{period=key;refresh()}}>{key}</button>
					{/each}
				</div>
				{#if replay && period==='일'}
					<div class="pair"><small>{replay.fund} · {dateLabel(replay.day)} · {replay.side} {won(replay.quantity)}주 × {won(replay.price)}원</small><button class="close" onclick={()=>replay=undefined}>표시 해제</button></div>
				{/if}
				{#key period}<PriceChart coin={listing.coin} onPrice={finished || fixed ? undefined : selectLimit} replay={period==='일'?replay:undefined} {sales} {unit} bind:hidden={hiddenAverages} bars={market.candles} average={account.averagePrice} {period}/>{/key}
				{#if selectedQuote && !fixed && !finished}<p class="mobile hint">선택한 지정가 {won(selectedQuote)}원</p>{/if}
			{/key}
			</div>
			<div class="book" class:hiddenMobile={tab!=='호가'}>
			<h2>호가창 <small>{closing?'직전 정규장 마감':'가격 / 잔량'}</small></h2>
			{#each [market.asks.slice(0,5).reverse(),market.bids.slice(0,5)] as levels,i}
				{#each levels as level}
					<button class="row" class:ask={!i} class:chosen={selectedQuote===level.price}
						onclick={()=>selectLimit(level.price)}>
						{i?'매수':'매도'} <strong>{won(level.price)}원</strong> {level.quantity}{unit}
					</button>
				{/each}
			{/each}
			<p class="mobile hint">{selectedQuote ? '선택한 지정가 '+won(selectedQuote)+'원' : '호가를 누르면 지정가에 반영됩니다.'}</p>
			</div>
			<div class="economy" class:hiddenMobile={tab!=='뉴스'}>
				<h2>{listing.name} <small>{listing.sector}</small></h2>
				{#if financials.report !== null}
					<div class="forecast">
						<div><small>분기 예상 매출</small><strong>{won(financials.revenue ?? 0)}억 원</strong></div>
						<div><small>예상 영업이익</small><strong>{won(financials.profit ?? 0)}억 원</strong></div>
					</div>
					{#if financials.lastProfit !== undefined}
						<p>최근 발표 영업이익 {won(financials.lastProfit)}억 원</p>
					{/if}
					{#if financials.expectation}
						<p>발표 전 시장 기대 · 예상 이익 대비 {financials.expectation>0?'+':''}{(financials.expectation*100).toFixed(1)}%</p>
					{/if}
					<p>다음 실적 발표 · {dateLabel(financials.report)}</p>
					{#if financials.review !== null}
						<p>선박 공급 계약 {financials.contracted?'진행 중':'없음'} · 다음 심사 {dateLabel(financials.review)}</p>
					{/if}
				{:else}
					<p>가상화폐는 기업 실적 발표가 없습니다.</p>
				{/if}
				<h2>시장 뉴스 <small>{dateLabel(economy.day)}</small></h2>
				<div class="pair">
					<button class:active={!related} aria-pressed={!related} onclick={()=>related=false}>전체</button>
					<button class:active={related} aria-pressed={related} onclick={()=>related=true}>관련 뉴스</button>
				</div>
				<div class="feed">
					{#each headlines as story}
						<article>
							<small>{dateLabel(story.day)} · {story.kind}{story.strength ? ` · 강도 ${story.strength} · 신뢰도 ${story.confidence}%` : ''}</small>
							<button class="story" onclick={()=>chartFor(story.targets[0])}>{story.headline}</button>
							<div class="filters">
								{#each story.targets as id}
									<button onclick={()=>chartFor(id)}>{listings.find(item=>item.id===id)?.name} ›</button>
								{/each}
							</div>
						</article>
					{:else}
						<p>공개된 관련 소식이 없습니다.</p>
					{/each}
				</div>
			</div>
			{#if !finished}<div class="mobile quick" class:chartActions={tab==='차트'}>
				<button class="buy" onclick={()=>prepareOrder('buy')}>매수</button>
				<button class="sell" onclick={()=>prepareOrder('sell')}>매도</button>
			</div>{/if}
		</section>
		<section class="ticket" class:hiddenMobile={tab!=='주문' && tab!=='종목'}>
			<div class="orderPanel" class:hiddenMobile={tab!=='주문'}>
			{#if finished}<p>거래가 종료되었습니다.</p>{:else}
			{#if risk.frozenThrough && !risk.bankrupt}<p class="halt">미수동결 · {risk.frozenThrough}번째 장까지 미수 불가</p>{/if}
			{#if market.regulation.mode==='VI'}<p class="halt">VI 단일가 접수 중 · 미수 불가 · 시장가 매수는 현재가 기준 예약</p>{/if}
			{#if risk.liquidating}<p>신규 주문 제한 · {risk.note}</p>{/if}
			<div class="mobile sides">
				<button class:buy={side==='buy'} aria-pressed={side==='buy'} onclick={()=>{side='buy';reviewingSale=false}}>매수</button>
				<button class:sell={side==='sell'} aria-pressed={side==='sell'} onclick={()=>side='sell'}>매도</button>
			</div>
			<h2 class="desktop">내 계좌</h2>
			<p class="desktop">현금 <strong>{won(account.cash)}원</strong></p>
			<p>주문 가능 <strong>{won(available)}원</strong></p>
			{#if account.reservedCash}<small>전체 매수 예약금 {won(account.reservedCash)}원</small>{/if}
			<p>보유 {account.shares}{unit} · 매도 가능 {sellable}{unit}</p>
			{#if reviewingSale}
				<div class="pair desktop review" bind:this={sellPanel}>
					<strong>{listing.name} 매도</strong>
					<button class="close" onclick={()=>{reviewingSale=false;message=''}}>일반 주문</button>
				</div>
			{:else}
				<h2 class="desktop">주문</h2>
			{/if}
			{#if fixed}
				<p>시간외 거래가 <strong>{won(market.closePrice)}원</strong> · 종가 고정</p>
			{:else}
			<div class="pair types">
				<button aria-pressed={orderType==='지정가'} class:active={orderType==='지정가'} onclick={()=>orderType='지정가'}>지정가</button>
				{#if !listing.coin}
					<button aria-pressed={atClose} class:active={atClose} onclick={()=>orderType='조건부지정가'}>조건부지정가</button>
				{/if}
				<button aria-pressed={!limit} class:active={!limit} onclick={()=>{orderType='시장가';selectedQuote=null}}>시장가</button>
			</div>
			{#if limit}
				<label for="price">가격 (원) · 호가 단위 {won(increment(price || 1))}원</label>
				<div class="pair">
					<button aria-label="한 호가 낮추기" disabled={!price || price<=1} onclick={()=>{price=movePrice(price,-1);selectedQuote=null}}>−</button>
					<input id="price" type="number" min="1" step="any" bind:value={price} oninput={()=>selectedQuote=null} aria-invalid={invalid}
						onkeydown={e=>{
							if (price && (e.key==='ArrowUp'||e.key==='ArrowDown')) {
								e.preventDefault();
								selectedQuote=null;
								price=movePrice(price,e.key==='ArrowUp'?1:-1);
							}
						}}/>
					<button aria-label="한 호가 높이기" disabled={!price} onclick={()=>{price=movePrice(price,1);selectedQuote=null}}>+</button>
				</div>
				{#if invalid}<small>호가 단위에 맞는 가격을 입력하세요.</small>{/if}
			{/if}
			{#if atClose}
				<small class="explain">정규장 마감 시 잔량을 시장가로 전환합니다. 지정가보다 불리하게 체결될 수 있으며 매수는 가용 현금까지 사용합니다.</small>
			{/if}
			{#if closing && !limit}
				<small class="explain">시장가 매수 예약금은 직전 종가 × 수량입니다. 시가가 높으면 주문 가능 금액 내에서 추가 사용하며 부족한 잔량은 취소됩니다.</small>
			{/if}
			{#if limit && !atClose && !invalid}
				<small class="explain">매수는 지정가 이하, 매도는 지정가 이상에서 체결됩니다. 미체결 잔량은 {closing?'다음 정규장':'정규장'} 마감 시 만료됩니다.</small>
			{/if}
			{/if}
			<label for="quantity">수량 ({unit})</label>
			<div class="pair amount">
				<input id="quantity" type="number" min="1" bind:value={quantity}/>
				<button disabled={finished || blocked || !sellable} onclick={()=>{quantity=sellable;side='sell'}}>매도 전량 선택</button>
			</div>
			{#if closing && !limit && Number.isSafeInteger(quantity) && quantity>0 && Number.isSafeInteger(market.closePrice*quantity)}
				<small class="explain">매수 시 예약금 {won(market.closePrice*quantity)}원</small>
			{/if}
			<div class="mobile">
				<button class:buy={side==='buy'} class:sell={side==='sell'}
					disabled={finished || blocked || risk.liquidating || market.regulation.mode==='거래정지' || market.sidecar?.side===side || invalid || !Number.isSafeInteger(quantity) || quantity<1 || (side==='sell' && quantity>sellable)}
					onclick={()=>submit(side)}>{side==='buy'?'매수':'매도'} 주문</button>
			</div>
			<div class="pair desktop">
				{#if !reviewingSale}
					<button class="buy" disabled={finished || blocked || risk.liquidating || market.regulation.mode==='거래정지' || market.sidecar?.side==='buy' || invalid} onclick={()=>submit('buy')}>매수</button>
				{/if}
				<button class="sell" disabled={finished || blocked || risk.liquidating || market.regulation.mode==='거래정지' || market.sidecar?.side==='sell' || invalid || quantity>sellable} onclick={()=>submit('sell')}>{reviewingSale?'매도 주문':'매도'}</button>
			</div>
			<details class="advanced">
				<summary>미수 거래 · 채무 {won(risk.debt)}원</summary>
				<p>게임 내 주식 시장가 매수 전용 · 체결액의 절반을 빌립니다. 추가 매수도 최초 상환일을 따릅니다.</p>
				<p>세션당 이자 {rules.dailyBps/100}% · {rules.term}세션 뒤 개장 시 상환 · 담보 비율 {rules.minimumRatio}% 미만 또는 만기 시 예약 취소 후 현금과 보유 자산으로 자동 정산합니다.</p>
				<p>원금 {won(risk.principal)}원 · 이자 {won(risk.interest)}원</p>
				{#if risk.ratio!==null}<p>담보 비율 {risk.ratio.toFixed(1)}% · 순자산 {won(risk.equity)}원</p>{/if}
				{#if !listing.coin}
					<button class="buy" disabled={finished || blocked || !economy.open || !!risk.frozenThrough || !!market.regulation.mode || market.regulation.creditBlocked || market.sidecar?.side==='buy' || risk.liquidating || !available}
						onclick={()=>submit('buy','margin')}>시장가 미수 매수 · {quantity ?? 0}주</button>
				{/if}
			</details>
			<p role="status">{message}</p>
			<button class="allOrders" onclick={manageOrders}>전체 주문 관리 · 예약 {pending.length}건</button>
			<h2>{listing.name} 미체결 {account.orders.length}건</h2>
			{#each account.orders as order}
				<p>{order.side==='buy'?'매수':'매도'} {order.price ? won(order.price)+'원' : '시장가'} × {order.remaining}{unit}
					<button disabled={blocked} onclick={()=>cancel(order.id)}>취소</button></p>
			{/each}
			{/if}
			</div>
			<div class="watch" class:hiddenMobile={tab!=='종목'}>
				<div class="pair modes">
					<button class:active={!onlyFavorites} aria-pressed={!onlyFavorites} onclick={()=>onlyFavorites=false}>전체 종목</button>
					<button class:active={onlyFavorites} aria-pressed={onlyFavorites} onclick={()=>onlyFavorites=true}>관심 종목</button>
				</div>
				<input type="search" placeholder="종목명 검색" aria-label="거래 화면 종목 검색" bind:value={watchQuery}/>
				<div class="pair">
					<select aria-label="산업군" bind:value={watchSector}>
						<option value="">모든 산업군</option>
						{#each sectors as name}<option>{name}</option>{/each}
					</select>
					<select aria-label="정렬 기준" bind:value={sortBy}>
						{#each ['기본순','상승률순','하락률순','거래량순'] as sort}<option>{sort}</option>{/each}
					</select>
				</div>
				{#if onlyFavorites && showingHoldings}<small>관심 종목이 없어 보유 종목을 표시합니다.</small>{/if}
				<p>{watchRows.length}종목 · 직전 종가 대비 · 세션 거래량</p>
				{#key [watchQuery,watchSector,onlyFavorites,sortBy].join(':')}
					<div class="watchlist">
						{#each watchRows as item (item.id)}
							<button class="listing" class:active={index===item.i} onclick={()=>chartFor(item.id)}>
								<strong>{#if quotes[item.i].regulation.mode || quotes[item.i].regulation.level}<small class="halt">{quotes[item.i].regulation.mode ?? quotes[item.i].regulation.level} </small>{/if}{#if quotes[item.i].sidecar}<small class="halt">{quotes[item.i].sidecar?.side==='buy'?'매수':'매도'} 사이드카 </small>{/if}{favorites.includes(item.id)?'★ ':''}{item.name}</strong>
								<strong>{won(item.price)}원</strong>
								<small>{item.sector} · {won(item.volume)}{item.coin?'개':'주'} · {age(quotes[item.i].elapsedTicks)}</small>
								<span class:up={item.change>0} class:down={item.change<0}>{item.change>0?'+':''}{item.change.toFixed(2)}%</span>
							</button>
						{:else}
							<p>{onlyFavorites && !watchIds.length?'종목명 옆 ☆ 버튼으로 추가하세요.':'조건에 맞는 종목이 없습니다.'}</p>
						{/each}
					</div>
				{/key}
			</div>
		</section>
	</div>
	<p>{role==='solo'?'경기 시드 '+seed:'멀티플레이'} · 한 계절 {time(total)} · 모의 거래 전용 · 새로고침 시 초기화</p>
	</div>
	{/if}
</main>

<style>
	.network{margin:12px auto;padding:14px;border:1px solid var(--border);border-radius:14px;background:var(--panel)}
	.network.lobby{max-width:680px;margin:6vh auto;padding:clamp(16px,4vw,32px)}
	.lobby h1{font-size:24px;margin:0 0 18px}
	.lobby h1 small{font-size:16px}
	.lobby .sell{width:100%;margin-top:18px;font-weight:700}
	.lobby .roster{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin:16px 0}
	.roster span{padding:10px;background:var(--control);border-radius:8px;overflow-wrap:anywhere}
	.inviteContent{display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;gap:8px;text-align:center;margin:14px 0}
	.inviteContent .qrCopy{width:min(100%,280px);padding:0;border:0;background:white;cursor:copy}
	.qrCopy img{display:block;width:100%;height:auto}
	.inviteContent a{max-width:100%;user-select:all}
	.network a{display:block;overflow-wrap:anywhere;color:var(--accent);font-size:13px;margin:6px 0}
	.network p{margin:8px 0;overflow-wrap:anywhere}
	.network summary{cursor:pointer}
	.roomHead{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px}
	.roomHead strong{margin-right:auto}
	.pauseBanner{position:fixed;z-index:90;top:42%;left:50%;transform:translateX(-50%);padding:18px;border-radius:12px;color:var(--accent);background:var(--panel);border:2px solid currentColor;box-shadow:0 0 0 100vmax #0005;text-align:center;pointer-events:none}
	.session{border:1px solid var(--border);border-radius:14px;padding:14px;margin-bottom:14px;background:var(--panel)}
	.session .pair{flex-wrap:wrap;font-size:14px;font-variant-numeric:tabular-nums}
	.session .pair strong:last-child,.current{color:var(--accent)}
	.timeline,.durations{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:12px 0}
	.timeline>div{background:var(--control);border-radius:4px;text-align:center;font-size:13px;padding-top:6px;overflow:hidden}
	.timeline>div div{height:3px;background:var(--focus);margin-top:6px}
	.durations label{margin:0;font-size:13px}
	.durations input{padding:9px 4px}
	.stats,.periods{display:flex;gap:6px 14px;flex-wrap:wrap;font-size:14px;margin-bottom:12px}
	.periods{gap:4px}
	.periods button{padding:9px 5px;flex:auto;font-size:13px}
	@media(max-width:450px){.durations{grid-template-columns:1fr 1fr}.periods button{min-width:21%}}

	.watchlist{max-height:min(55dvh,510px);overflow-y:auto;overscroll-behavior:contain}
	.watch select{min-width:0;font-size:14px;padding:10px 6px}
	.watch .listing small{font-size:12px}
	.listing strong{font-size:15px}

	.risk{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:10px 0 16px;font-size:14px}
	.risk button{padding:8px}
	.risk{color:var(--accent)}
	.advanced{margin-top:12px;padding:6px;border:1px solid var(--border);border-radius:10px}
	.advanced button,select{width:100%}
	select{font:inherit;color:var(--text);background:var(--control);border:none;border-radius:8px;padding:10px;margin:6px 0}
	:global(html) {
		color-scheme: light dark;
		--page: #f3f6fb;
		--panel: #ffffff;
		--text: #17243b;
		--muted: #40536c;
		--border: #ced9e8;
		--grid: #e2e9f2;
		--control: #eaf0f8;
		--scroll-thumb: #798da8;
		--selected: #d4e4fa;
		--accent: #164f96;
		--focus: #165eb5;
		--star: #774d00;
		--rise: #ac1e35;
		--fall: #1356a8;
		--candle-up: #d22b42;
		--candle-down: #1966c8;
		--bid: #ffebee;
		--ask: #e7f1ff;
		--overlay: #172c495e;
		--veil: #f3f6fbea;
	}
	@media (prefers-color-scheme: dark) {
		:global(html) {
			--page: #0c111a;
			--panel: #151e2c;
			--text: #eef4ff;
			--muted: #afc0d7;
			--border: #334259;
			--grid: #273449;
			--control: #26364c;
			--scroll-thumb: #7e97b7;
			--selected: #364c69;
			--accent: #aed3ff;
			--focus: #76b6ff;
			--star: #ffd46e;
			--rise: #ff9393;
			--fall: #88bcff;
			--candle-up: #ff7979;
			--candle-down: #65afff;
			--bid: #402937;
			--ask: #1b3451;
			--overlay: #060a13cc;
			--veil: #070d19dd;
		}
	}
	@media (forced-colors: none) {
		:global(html), :global(body *) {
			scrollbar-width:thin;
			scrollbar-color:var(--scroll-thumb) var(--control);
		}
		@supports selector(::-webkit-scrollbar) {
			:global(html), :global(body *) {
				scrollbar-width:auto;
				scrollbar-color:auto;
			}
			:global(::-webkit-scrollbar){width:12px;height:12px}
			:global(::-webkit-scrollbar-track), :global(::-webkit-scrollbar-corner){
				background:var(--control);
				border-radius:12px;
			}
			:global(::-webkit-scrollbar-thumb){
				background:var(--scroll-thumb);
				border:3px solid var(--control);
				border-radius:12px;
			}
			:global(::-webkit-scrollbar-thumb:hover){background:var(--accent)}
			:global(::-webkit-scrollbar-thumb:active){background:var(--focus)}
		}
	}
	:is(button,input):focus-visible{outline:2px solid var(--focus);outline-offset:2px}
	.buy,.sell{color:white}
	input::placeholder{color:var(--muted);opacity:1}

	.manage strong{font-size:14px;color:var(--accent)}
	.modes{margin-top:12px}
	.modes button{font-size:14px;padding:12px 4px}
	article{border-top:1px solid var(--border);padding:14px 0}
	article p{margin:8px 0}
	.explain{display:block;line-height:1.5;margin:6px 0;word-break:keep-all}
	.allOrders{width:100%;color:var(--accent)}
	@media(max-width:540px){header>strong{display:none}header button{flex:auto;padding:10px 4px}}
	dialog{width:min(440px,86vw);max-height:80dvh;border:1px solid var(--border);border-radius:16px;color:inherit;background:var(--panel);padding:14px}
	dialog::backdrop{background:var(--overlay)}
	.pair .close{flex:none}
	.filters{display:flex;gap:5px;flex-wrap:wrap}
	.filters button{font-size:14px;padding:9px}
	.listing{display:grid;grid-template-columns:1fr auto;width:100%;text-align:left;gap:4px;margin-top:5px}
	.listing :nth-child(even){text-align:right}
	.up{color:var(--rise)}.down{color:var(--fall)}
	.pick{font-weight:700;padding:10px 8px}
	@media(max-width:430px){
		.instrument{flex-wrap:wrap}
		.instrument button.favorite{font-size:0}
		.instrument .favorite::before{content:'☆';font-size:18px}
		.instrument .favorite[aria-pressed=true]::before{content:'★'}
	}
	section.menu{max-width:1000px;margin:clamp(8px,8vh,96px) auto;display:grid;grid-template-columns:1.42fr 1fr;padding:0;box-shadow:0 18px 50px #0b28400b}
	.overview,.setup{min-width:0;padding:clamp(20px,3vw,36px)}
	.overview{align-self:center}
	.menuTitle{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:24px}
	.menu h1{font-size:26px;margin:0;letter-spacing:-1px}
	.setup{border-left:1px solid var(--border);align-self:stretch;display:flex;flex-direction:column;justify-content:center}
	.setup h2{font-size:20px;margin:0 0 16px}
	.capital{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}
	.capital strong{display:block;margin-top:4px;font-size:18px}
	.capital div:last-child{text-align:right;color:var(--accent)}
	.menu p{line-height:1.55;font-size:13px;word-break:keep-all;margin:10px 0}
	.menu p:last-child{margin-bottom:0}
	.menu summary{font-size:14px;padding:10px 0}
	.menu button{width:100%;font-weight:700;margin-top:10px}
	@media(max-width:840px){
		section.menu{grid-template-columns:1fr;max-width:490px;margin:0 auto}
		.overview,.setup{padding:16px}
		.menuTitle{margin-bottom:14px}
		.menu h1{font-size:21px}
		.setup{border-left:0;border-top:1px solid var(--border)}
		.setup h2{display:none}
		.capital strong{font-size:16px}
	}
	summary{cursor:pointer;color:var(--accent);padding:8px}
	#price{appearance:textfield;min-width:0}
	#price::-webkit-inner-spin-button{appearance:none}
	:global(body){margin:0;background:var(--page);color:var(--text);font:16px system-ui}
	main{max-width:1100px;margin:auto;padding:4vw}
	header,.row,.pair{display:flex;align-items:center;justify-content:space-between;gap:10px}
	header{margin-bottom:24px;flex-wrap:wrap}
	header strong{font-size:23px}
	.grid{display:grid;grid-template-columns:1.7fr 1fr;gap:16px}
	section{background:var(--panel);border:1px solid var(--border);border-radius:16px;padding:24px;min-width:0}
	h2{font-size:18px;margin:28px 0 16px}
	h2:first-child{margin-top:0}
	small,span,p,label{color:var(--muted);font-size:14px}
	b{font-size:32px}
	button,input{font:inherit;color:inherit;background:var(--control);border:0;border-radius:8px;padding:12px}
	button{cursor:pointer}
	button:where(:enabled:hover),.active{background:var(--selected)}
	button:disabled{opacity:.5}
	.row,input{width:100%;box-sizing:border-box;margin:6px 0}
	.row{color:var(--rise)}
	.ask{color:var(--fall)}
	.pair button{flex:1}
	.amount button{flex:none;font-size:14px}
	.favorite[aria-pressed=true]{color:var(--star)}
	.amount{margin-bottom:12px}
	#quantity{min-width:0}
	button:disabled{cursor:default}
	label{display:block;margin:16px 0}
	.buy{background:#bb394b}.sell{background:#2363ba}
	.instrument{display:flex;align-items:center;gap:14px;margin-bottom:16px}
	.instrument b{font-size:24px;font-variant-numeric:tabular-nums}
	.instrument .favorite{margin-left:auto;font-size:14px}
	.row.chosen{outline:2px solid var(--focus)}
	.forecast{display:grid;grid-template-columns:1fr 1fr;gap:8px}
	.forecast div{padding:12px;border-radius:10px;background:var(--control)}
	.forecast strong{display:block;margin-top:6px}
	.feed{max-height:340px;overflow:auto;margin-top:12px}
	.story{display:block;width:100%;padding:9px 0;text-align:left;background:none;line-height:1.5;word-break:keep-all}
	.story:hover{text-decoration:underline}
	.holding{display:grid;grid-template-columns:1fr auto;gap:9px;width:100%;margin:12px 0;text-align:left}
	.holding :nth-child(even){text-align:right}
	.holding span{font-size:13px}
	.review{margin:16px 0;color:var(--fall)}
	@media(max-width:400px){
		.holding{grid-template-columns:1fr}
		.holding :nth-child(even){text-align:left}
		header button{font-size:12px;padding:10px 4px}
	}
	.economy h2{margin:24px 0 12px}
	.headline{width:100%;font-size:13px;align-items:center;margin-bottom:12px}
	.headline strong{white-space:nowrap;color:var(--accent)}
	.headline span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
	.goal{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:8px}
	.goal progress{flex:1;min-width:90px;height:8px;accent-color:var(--accent)}
	.mobile{display:none}
	@media(min-width:1160px){
		main{max-width:none;padding:16px 1.5vw}
		header{margin-bottom:10px;justify-content:flex-start}
		header>strong{margin-right:auto}
		header button,.grid button:not(.row,.listing,.story){padding:9px 11px}
		.session{display:grid;grid-template-columns:1fr 1fr;align-items:center;column-gap:24px}
		.session .goal{margin:0}
		.session .timeline{grid-column:1/-1}
		.session>small{grid-column:1/-1}
		.orderPanel input{padding:9px;margin:3px 0}
		.orderPanel .explain{font-size:13px}
		.grid .orderPanel h2:first-of-type{margin-top:0}
		.economy p{margin:9px 0}
		.grid{grid-template-columns:minmax(290px,1fr) minmax(400px,1.6fr) minmax(320px,1fr);gap:12px;align-items:start}
		.market,.ticket{display:contents}
		.grid section>div:not(.quick){min-width:0;background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:16px}
		.economy{grid-area:1/1/3/2}
		.economy h2:first-child{margin-top:0}
		.feed{max-height:max(330px,calc(100dvh - 575px))}
		.chartPanel{grid-area:1/2}
		.book{grid-area:2/2}
		.orderPanel{grid-area:1/3/3/4}
		.grid .row{margin:2px 0;padding:6px 10px}
		.orderPanel p,.orderPanel label{margin:9px 0}
		.orderPanel h2{margin:12px 0}
		.session{padding:10px 14px;margin-bottom:10px}
		.timeline{margin:6px 0}
		.instrument{margin-bottom:8px}
	}
	@media(min-width:1160px) and (max-width:1539px){
		.ticket{display:block;grid-area:1/3/3/4;border:0;padding:0;background:none}
		.grid .ticket .watch{margin-top:12px}
		.grid{grid-template-rows:auto 1fr}
	}
	@media(min-width:1540px){
		.grid{grid-template-columns:minmax(300px,1fr) minmax(430px,1.55fr) minmax(300px,1fr) minmax(310px,1fr)}
		.grid .watch{grid-area:1/4/3/5}
		.watchlist{max-height:max(340px,calc(100dvh - 495px))}
	}
	@media(min-width:1780px){
		.grid{grid-template-columns:1.1fr 1.65fr minmax(235px,.8fr) 1.1fr 1.1fr}
		.book{grid-area:1/3}
		.orderPanel{grid-area:1/4}
		.grid .watch{grid-area:1/5}
		.grid .row{margin:3px 0;padding:9px 8px}
	}
	@media(max-width:760px){
		main{padding:12px}
		.grid{grid-template-columns:1fr}
		section{padding:14px}
		.mobile{display:flex;gap:8px}
		.mobile button{flex:1;min-height:44px;font-weight:650}
		.desktop,.hiddenMobile{display:none}
		header{gap:6px;margin-bottom:14px}
		header strong{margin-right:auto;font-size:16px}

		header button,.instrument .favorite{padding:10px 8px;font-size:13px}
		.instrument{gap:8px;margin:0 0 10px}
		.instrument b{font-size:19px}
		.tabs{margin-bottom:12px;border-bottom:1px solid var(--border)}
		.tabs button{border-radius:0;background:none;color:var(--muted)}
		.tabs button[aria-pressed=true]{box-shadow:inset 0 -3px var(--focus);color:var(--text)}
		.market .economy h2{margin:12px 0}
		.market h2{font-size:16px;margin:0 0 8px}
		.market p,.ticket p{margin:10px 0}
		.tabs button{padding:10px 3px;white-space:nowrap}
		.market .row{padding:8px 12px;min-height:36px;margin:3px 0;background:var(--bid)}
		.market .ask{background:var(--ask)}
		.quick{position:sticky;bottom:0;background:var(--panel);padding:14px 0 max(6px,env(safe-area-inset-bottom))}
		.quick.chartActions{position:static}
		.ticket label{margin:12px 0 0}
		.ticket h2{font-size:16px;border-top:1px solid var(--border);padding-top:14px;margin:16px 0}
		.ticket .amount{margin-bottom:8px}
		.ticket button{min-height:42px}
		.hint{justify-content:center}
	}
	@media(max-width:350px){
		.instrument .favorite{font-size:12px;padding:10px 4px}
		.instrument{gap:4px}
		.instrument b{font-size:16px}
	}
	.halt{color:var(--star);font-weight:700}
	.grid .types{gap:4px}
	.grid .types button{padding:10px 3px;font-size:14px;white-space:nowrap}
	.grid .types button:nth-child(2):not(:last-child){flex:1.65}
	.fill{display:block;text-align:left;margin:4px 0;font-size:14px;width:100%}
	.report{grid-column:1/-1;min-width:0}
	.report details{border-top:1px solid var(--border);padding:4px 0}
</style>
