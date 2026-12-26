<script lang="ts">
	import type { createMarket } from './engine/market.ts';

	let { listings, current, chosen=$bindable() }: { listings:ReturnType<typeof createMarket>; current:number|null; chosen:number }=$props();
	const item=$derived(listings[current ?? chosen]);
	const format=(n:number)=>n.toLocaleString('ko-KR');
	const options=[1,0,3];
	const history=$derived(item.sim.snapshot('일').candles);
	const bars=$derived(history.slice(-45));
	const last=$derived(bars[bars.length-1]);
	const change=$derived(100*(last.close/(history.at(-46)?.close??bars[0].open)-1));
	const high=$derived(Math.max(...bars.map(b=>b.high)));
	const low=$derived(Math.min(...bars.map(b=>b.low)));
	const values=$derived(bars.flatMap(b=>b.averages.slice(0,2)).filter(v=>v!==null));
	const top=$derived(Math.max(high,...values));
	const bottom=$derived(Math.min(low,...values));
	const peak=$derived(Math.max(1,...bars.map(b=>b.volume)));
	const y=(p:number)=>top===bottom?92:14+154*(top-p)/(top-bottom);
	const x=(i:number)=>7+10*i;
	const date=(d:number)=>last.start-d+(current===null?1:0);
</script>

<div class="preview">
	{#if current===null}
		<div class="tabs" role="group" aria-label="미리보기 종목">
			{#each options as i}
				<button aria-pressed={chosen===i} onclick={()=>chosen=i}>{listings[i].name}</button>
			{/each}
		</div>
	{/if}
	<div class="quote">
		<strong>{item.name}</strong>
		<span>{format(last.close)}원</span>
		<b class:up={change>0} class:down={change<0} title="최근 45일 등락률">{change>0?'+':''}{change.toFixed(2)}%</b>
	</div>
	<div class="meta">
		<span>최근 {bars.length}일 · 일봉</span>
		<span class="ma5">━ 5일</span><span class="ma20">━ 20일</span>
	</div>
	<svg viewBox="0 0 450 244" role="img" aria-label={item.name+' 일봉, 5일·20일 이동평균선과 거래량'}>
		{#each [14,53,91,130,168,184,242] as line}
			<line x1="0" x2="450" y1={line} y2={line} stroke="var(--grid)"/>
		{/each}
		{#each bars as bar,i}
			{@const center=x(i)}
			{@const color=!bar.volume?'var(--muted)':bar.close>=bar.open?'var(--candle-up)':'var(--candle-down)'}
			<g stroke={color}>
				<title>{date(bar.start)?date(bar.start)+'일 전':'최신'} · 시가 {format(bar.open)} · 고가 {format(bar.high)} · 저가 {format(bar.low)} · 종가 {format(bar.close)} · 거래량 {format(bar.volume)}</title>
				<line x1={center} x2={center} y1={y(bar.high)} y2={y(bar.low)} stroke-width="1.2"/>
				<line x1={center} x2={center} y1={y(Math.max(bar.open,bar.close))} y2={y(Math.min(bar.open,bar.close))+1.3} stroke-width="6"/>
				{#if bar.volume}
					<line x1={center} x2={center} y1="241" y2={241-Math.max(1,52*bar.volume/peak)} stroke-width="6" opacity=".65"/>
				{/if}
			</g>
		{/each}
		{#each [0,1] as index}
			<polyline points={bars.flatMap((b,i)=>b.averages[index]===null?[]:[x(i)+','+y(b.averages[index])]).join(' ')}
				class:ma5={index===0} class:ma20={index===1} stroke="currentColor" stroke-width="1.7" fill="none" stroke-linejoin="round" pointer-events="none"/>
		{/each}
	</svg>
	<div class="dates"><span>{date(bars[0].start)}일 전</span><span>거래량</span><span>{current===null?'직전 종가':'최신'}</span></div>
	<div class="range">
		<span>고가 <strong>{format(high)}원</strong></span>
		<span>저가 <strong>{format(low)}원</strong></span>
	</div>
</div>

<style>
	.preview{min-width:0;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
	.tabs,.meta,.quote,.dates,.range{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
	.tabs{gap:4px;padding:4px;background:var(--control);border-radius:12px}
	button{font:inherit;color:inherit;border:none;flex:1;padding:9px 0;cursor:pointer;border-radius:8px;background:transparent}
	button[aria-pressed=true]{background:var(--panel);color:var(--accent);font-weight:700;box-shadow:0 1px 4px #0001}
	button:hover{color:var(--accent)}
	.quote{margin:22px 0 6px;font-size:clamp(17px,2vw,22px);color:var(--text);font-weight:700}
	.quote b{font-size:15px;margin-left:auto}
	.up{color:var(--rise)}.down{color:var(--fall)}
	.meta span:first-child{margin-right:auto}
	.ma5{color:#087866}.ma20{color:#ad5600}
	@media(prefers-color-scheme:dark){.ma5{color:#4be0bf}.ma20{color:#ffad59}}
	svg{width:100%;display:block;margin:10px 0 4px}
	.dates,.range{justify-content:space-between}
	.dates{font-size:12px}
	.range{border-top:1px solid var(--border);margin-top:14px;padding-top:12px}
	.range strong{color:var(--text)}
	@media(max-width:760px){
		.quote{margin-top:12px}
		.range{display:none}
		.tabs button{padding:7px 0}
	}
</style>
