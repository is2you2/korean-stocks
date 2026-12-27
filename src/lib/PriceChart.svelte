<script lang="ts">
	import { untrack } from 'svelte';
	import { tickSize } from './engine/tick.ts';
	import { windows } from './engine/history.ts';
	import type { Simulation } from './engine/simulation.ts';

	let { coin, onPrice, bars, average, period, sales, unit, replay, hidden = $bindable([]) }: {
		coin:boolean;
		onPrice?: (price:number)=>void;
		bars: ReturnType<Simulation['snapshot']>['candles'];
		average: number;
		period: string;
		sales: [number,number][];
		unit: string;
		replay?: { day:number; price:number; side:string };
		hidden: number[];
	} = $props();
	const spacing = [4,6,9,13,18,24,32,44,60];
	let zoom = $state(4);
	const step = $derived(spacing[zoom]);
	const bodyWidth = $derived(Math.round(step*.56));
	let previousStep = spacing[4];
	let viewport = $state<HTMLDivElement>();
	let width = $state(0);
	let offset = $state(0);
	let live = $state(true);
	let previousStart = 0;
	const first = $derived(bars[0]?.start ?? 0);
	const last = $derived(bars.at(-1)?.start ?? 0);
	const contentWidth = $derived(Math.max(width, bars.length * step));
	const padding = $derived(contentWidth - step * bars.length);
	const startIndex = $derived(Math.max(0,Math.floor((offset-padding)/step)));
	const endIndex = $derived(Math.ceil((offset+width-padding)/step));
	const left = $derived(Math.max(0,startIndex-1));
	const drawn = $derived(bars.slice(left,endIndex+1));
	const center = (i:number) => padding+(left+i+.5)*step;
	const visible = $derived(bars.slice(startIndex,endIndex));
	const maxVolume = $derived(Math.max(1,...visible.map(bar=>bar.volume)));
	const values = $derived(visible.flatMap(bar=>bar.averages.filter((_,i)=>!hidden.includes(windows[i]))).filter(v=>v!==null));
	const sellPrices = $derived(sales.map(([price])=>price));
	const high = $derived(Math.max(average, ...sellPrices, ...values, ...visible.map(bar=>bar.high)));
	const low = $derived(Math.min(average || Infinity, ...sellPrices, ...values, ...visible.map(bar=>bar.low), high));
	const y = (price:number) => high === low ? 88 : 10 + 156 * Math.max(0,Math.min(1,(high-price)/(high-low)));
	const format = (value:number) => value.toLocaleString('ko-KR',{maximumFractionDigits:2});

	// Store screen coordinates so the candle follows wheel scrolling and live updates.
	let pointer=$state<{x:number;y:number}>();
	const cursor=$derived.by(()=>{
		if(!pointer || !width)return;
		const index=Math.floor((offset+pointer.x-padding)/step);
		const bar=bars[index];
		if(!bar)return;
		const raw=Math.max(1,high-(pointer.y-10)*(high-low)/156);
		const increment=coin?1:tickSize(raw);
		const price=Math.round(raw/increment)*increment;
		const day=((bar.day%360)+360)%360;
		const year=Math.floor(bar.day/360);
		const label=(year<0?(-year)+'년 전':(year+1)+'년')+' '+(Math.floor(day/30)+1)+'월 '+(day%30+1)+'일';
		return {bar,label,price,inVolume:pointer.y>=179,x:padding+(index+.5)*step,y:pointer.y,
			left:offset+(pointer.x<width/2?Math.max(4,width-173):5)};
	});
	function inspect(event:MouseEvent){
		if(!viewport)return;
		const rect=viewport.getBoundingClientRect();
		pointer={x:event.clientX-rect.left,y:event.clientY-rect.top};
	}
	function selectPrice(event:MouseEvent){
		if(event.detail)inspect(event);
		else pointer??={x:width-step/2,y:88};
		if(cursor && !cursor.inVolume)onPrice?.(cursor.price);
	}

	const marked=$derived(replay ? bars.findIndex(b=>b.start===replay.day) : -1);
	$effect(()=>{
		if(replay && marked>=0 && width)scrollToPrice(padding+step*(marked+.5)-width/2);
	});

	function scrollToPrice(left:number) {
		if (!viewport || !viewport.clientWidth) return;
		viewport.scrollLeft = left;
		readPosition();
	}
	function scrollWithWheel(event:WheelEvent) {
		if (!viewport || event.ctrlKey || event.metaKey || event.shiftKey || !event.cancelable) return;
		const {deltaMode,deltaX,deltaY}=event;
		if (Math.abs(deltaY)<=Math.abs(deltaX)) return;
		const {scrollLeft,scrollWidth,clientWidth}=viewport;
		if (scrollWidth<=clientWidth) return;
		event.preventDefault();
		// Fractional grid widths can leave a pixel of overflow at the right edge.
		const atEdge=deltaY<0 ? scrollLeft<=0 : scrollLeft+clientWidth>=scrollWidth-1;
		const page=atEdge ? window.innerHeight : clientWidth;
		const unit=deltaMode===WheelEvent.DOM_DELTA_LINE ? step
			: deltaMode===WheelEvent.DOM_DELTA_PAGE ? page : 1;
		if (atEdge) window.scrollBy(0,deltaY*unit);
		else scrollToPrice(scrollLeft+deltaY*unit);
	}
	function readPosition() {
		if (!viewport?.clientWidth) return;
		offset = Math.max(0,viewport.scrollLeft);
		live = viewport.scrollWidth - viewport.clientWidth - offset < 2;
	}
	$effect(() => {
		if (!viewport || !width) return;
		const start = first;
		const end = contentWidth;
		const nextStep = step;
		const stride = bars.length > 1 ? bars[1].start - start : 1;
		untrack(() => {
			// Keep the same historical candle in view when the oldest one expires.
			const removed = Math.max(0, (start - previousStart) / stride);
			const middle = (offset + width/2) / previousStep;
			scrollToPrice(live ? end : (middle - removed) * nextStep - width/2);
			previousStep = nextStep;
			previousStart = start;
		});
	});
</script>

<div class="tools">
	<span>{period}봉 · {live ? '최신' : (last-(visible.at(-1)?.start ?? last))+'봉 전'}</span>
	<button class="zoom" aria-label="차트 축소" title="축소 · 더 많은 봉 보기"
		disabled={zoom===0 || contentWidth<=width} onclick={()=>zoom--}>−</button>
	<button class="zoom" aria-label="차트 확대" title="확대 · 더 적은 봉 보기"
		disabled={zoom===spacing.length-1} onclick={()=>zoom++}>+</button>
	<button disabled={live} onclick={()=>scrollToPrice(contentWidth)}>최신</button>
</div>
<div class="averages">
	종가 이동평균
	{#each windows as n}
		<button aria-pressed={!hidden.includes(n)} aria-label={n+'봉 이동평균선'}
			onclick={()=>hidden=hidden.includes(n)?hidden.filter(v=>v!==n):[...hidden,n]}
			style:color={'var(--ma'+n+')'} title={n+'봉 이동평균'}>{n}</button>
	{/each}
</div>
<div class="scroll" bind:this={viewport} bind:clientWidth={width} onscroll={readPosition} onwheel={scrollWithWheel}>
	<svg width={contentWidth} height="244" role="img" aria-label="캔들, 종가 이동평균선 및 거래량 차트">
		<line x1="0" x2="100%" y1="179" y2="179" stroke="var(--muted)" opacity=".45"/>
		{#each drawn as bar,i (bar.start)}
			{@const x = center(i)}
			<g stroke={!bar.volume?'var(--muted)':bar.close>=bar.open?'var(--candle-up)':'var(--candle-down)'}>
				<title>시가 {format(bar.open)} · 고가 {format(bar.high)} · 저가 {format(bar.low)} · 종가 {format(bar.close)} · 거래량 {format(bar.volume)}</title>
				<line x1={x} x2={x} y1={y(bar.high)} y2={y(bar.low)}/>
				<line stroke-width={bodyWidth} x1={x} x2={x} y1={y(Math.max(bar.open,bar.close))} y2={y(Math.min(bar.open,bar.close))+1}/>
				{#if bar.volume}
					<line class="volume" stroke-width={bodyWidth} opacity=".72" x1={x} x2={x} y1="241" y2={241-Math.max(1,Math.min(56,56*bar.volume/maxVolume))}/>
				{/if}
			</g>
		{/each}
		{#each windows as n,j}
			{@const points = drawn.flatMap((bar,i)=>{
				const value=bar.averages[j];
				return value===null ? [] : [center(i)+','+y(value)];
			})}
			{#if !hidden.includes(n) && points.length>1}
				<polyline points={points.join(' ')} fill="none" stroke={'var(--ma'+n+')'}
					stroke-width="1.7" stroke-linejoin="round" pointer-events="none"/>
			{/if}
		{/each}
		{#if replay && marked>=0}
			{@const x=padding+step*(marked+.5)}
			<line x1={x} x2={x} y1="0" y2="244" stroke="var(--accent)" stroke-dasharray="4 3"/>
			<circle cx={x} cy={y(replay.price)} r="6" fill={replay.side==='매수'?'var(--rise)':'var(--fall)'} stroke="var(--panel)" stroke-width="2"/>
		{/if}
		{#each sales as [price,quantity],i (price)}
			<line class="sale" x1="0" x2="100%" y1={y(price)} y2={y(price)} stroke-width="1.7" stroke-dasharray="3 3">
				<title>매도 {i+1} · {format(price)}원 × {format(quantity)}{unit}</title>
			</line>
		{/each}
		{#if average}
			<line class="average" x1="0" x2="100%" y1={y(average)} y2={y(average)} stroke-width="2" stroke-dasharray="6 4"/>
		{/if}
		{#if cursor}
			<g stroke="var(--text)" stroke-dasharray="4 3" opacity=".8" pointer-events="none">
				<line x1={cursor.x} x2={cursor.x} y1="0" y2="244"/>
				<line x1="0" x2="100%" y1={cursor.y} y2={cursor.y}/>
			</g>
			<circle cx={cursor.x} cy={cursor.y} r="3" fill="var(--text)"/>
		{/if}
	</svg>
	<button class="inspect" style:width={contentWidth+'px'} aria-label="봉 가격 및 거래량 확인, 가격 영역에서 지정가 선택"
		onpointermove={inspect} onpointerleave={()=>pointer=undefined} onblur={()=>pointer=undefined}
		onclick={selectPrice}></button>
	{#if cursor}
		<div class="readout" style:left={cursor.left+'px'} style:top={cursor.y<90?'68px':'5px'}>
			<b>{cursor.label}{['월','반기','연'].includes(period)?' 시작':''}</b>
			{#if cursor.inVolume}
				<span class="target">거래량 <b>{format(cursor.bar.volume)}{unit}</b></span>
			{:else}
				<span>시가 <b>{format(cursor.bar.open)}원</b></span>
				<span>고가 <b>{format(cursor.bar.high)}원</b></span>
				<span>저가 <b>{format(cursor.bar.low)}원</b></span>
				<span>종가 <b>{format(cursor.bar.close)}원</b></span>
				<span class="target">위치 가격 <b>{format(cursor.price)}원</b></span>
				<small>{onPrice?'클릭하여 지정가 설정':'가격 조회 전용'}</small>
			{/if}
		</div>
	{/if}
</div>
{#if replay && marked<0}
	<p>최근 240일봉의 범위를 벗어난 체결입니다.</p>
{/if}
<div class="legend">
	<span>고가 {format(cursor?.bar.high ?? Math.max(0,...visible.map(b=>b.high)))} · 저가 {format(cursor?.bar.low ?? (visible.length?Math.min(...visible.map(b=>b.low)):0))}</span>
	<span>종가 {format(cursor?.bar.close ?? visible.at(-1)?.close ?? 0)}</span>
	<span>거래량 {format(cursor?.bar.volume ?? visible.at(-1)?.volume ?? 0)}</span>
	{#if average}<strong>┄ 평균 매수가 {format(average)}원</strong>{/if}
</div>
{#if sales.length}
	<div class="sales" aria-label="매도 예약 가격순">
		{#each sales as [price,quantity],i (price)}
			<span>┈ 매도 {i+1} · {format(price)}원 × {format(quantity)}{unit}</span>
		{/each}
	</div>
{/if}

<style>
	.tools,.legend{display:flex;align-items:center;flex-wrap:wrap;gap:6px;color:var(--muted);font-size:14px}
	.tools span{margin-right:auto}
	.tools .zoom{font-size:20px;line-height:1;width:38px;height:38px;padding:0}
	button{border:0;background:var(--control);border-radius:8px;padding:9px 12px;cursor:pointer;color:var(--text)}
	button:disabled{opacity:.5;cursor:default}
	.inspect{position:absolute;left:0;top:0;height:244px;background:transparent;border:0;border-radius:0;padding:0;cursor:crosshair}
	.readout{position:absolute;pointer-events:none;box-sizing:border-box;width:168px;background:var(--panel);border:1px solid var(--muted);border-radius:8px;padding:8px 10px;color:var(--text);font-size:13px;line-height:1.45;box-shadow:0 3px 12px #0002;font-variant-numeric:tabular-nums}
	.readout span{display:flex;justify-content:space-between}
	.readout small{color:var(--muted)}
	.target{color:var(--accent)}
	.scroll{position:relative;overflow-x:auto;overscroll-behavior-x:contain;margin:10px 0}
	svg{display:block;background:repeating-linear-gradient(var(--grid) 0 1px,transparent 1px 25%)}
	.averages,.scroll{--ma5:#087866;--ma20:#ad5600;--ma50:#7d3cca}
	@media(prefers-color-scheme:dark){
		.averages,.scroll{--ma5:#4be0bf;--ma20:#ffad59;--ma50:#ce9aff}
	}
	.averages{display:flex;align-items:center;gap:14px;color:var(--muted);font-size:13px;margin-top:6px}
	.averages button{font-weight:700;font-size:15px;min-width:38px;padding:7px}
	.averages button[aria-pressed=false]{text-decoration:line-through;opacity:.55;background:transparent}
	.sale{stroke:var(--fall)}
	.sales{display:flex;flex-wrap:wrap;gap:5px 12px;max-height:80px;overflow:auto;color:var(--fall);font-size:13px;margin-top:6px}
	.average{stroke:var(--star)}
	strong{color:var(--star)}
</style>
