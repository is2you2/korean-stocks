import { MarginAccount, weekday } from './risk.ts';
import { stream } from './random.ts';
import { createMarket, listings } from './market.ts';
import { defaults } from './simulation.ts';

type Id = typeof listings[number][0];
type Profile = {
	revenue: number; margin: number; peak: number; amplitude: number;
	report: number; contract?: { review: number; renewal: number; revenue: number };
};
const companies: Partial<Record<Id, Profile>> = {
	hanbit: { revenue: 3800, margin: .14, peak: 10, amplitude: .06, report: 15 },
	core: { revenue: 5100, margin: .19, peak: 11, amplitude: .08, report: 18 },
	snow: { revenue: 980, margin: .08, peak: 7, amplitude: .32, report: 22 },
	meal: { revenue: 1450, margin: .11, peak: 1, amplitude: .09, report: 25 },
	wave: { revenue: 4200, margin: .09, peak: 5, amplitude: .03, report: 27,
		contract: { review: 12, renewal: .65, revenue: 560 } },
	east: { revenue: 9200, margin: .12, peak: 9, amplitude: .04, report: 30,
		contract: { review: 48, renewal: .52, revenue: 940 } },
	moon: { revenue: 2400, margin: .23, peak: 12, amplitude: .17, report: 33 },
	square: { revenue: 820, margin: .16, peak: 8, amplitude: .14, report: 37 },
	winter: { revenue: 1830, margin: 0.09, peak: 1, amplitude: 0.28, report: 39 },
	frost: { revenue: 3440, margin: 0.13, peak: 7, amplitude: 0.21, report: 41 },
	bloom: { revenue: 1450, margin: 0.18, peak: 3, amplitude: 0.04, report: 43 },
	cell: { revenue: 790, margin: 0.08, peak: 11, amplitude: 0.05, report: 45 },
	level: { revenue: 4700, margin: 0.07, peak: 4, amplitude: 0.13, report: 47 },
	land: { revenue: 2210, margin: 0.06, peak: 9, amplitude: 0.15, report: 49 },
	silver: { revenue: 8300, margin: 0.22, peak: 12, amplitude: 0.04, report: 51 },
	maru: { revenue: 1620, margin: 0.15, peak: 11, amplitude: 0.06, report: 53 },
	cloud: { revenue: 6190, margin: 0.08, peak: 8, amplitude: 0.19, report: 55 },
	miles: { revenue: 950, margin: 0.12, peak: 7, amplitude: 0.25, report: 57 },
	power: { revenue: 9200, margin: 0.1, peak: 8, amplitude: 0.15, report: 59 },
	tide: { revenue: 1930, margin: 0.07, peak: 1, amplitude: 0.17, report: 61 },
	store: { revenue: 2650, margin: 0.05, peak: 12, amplitude: 0.16, report: 63 },
	cargo: { revenue: 3810, margin: 0.08, peak: 11, amplitude: 0.14, report: 65 },
	shield: { revenue: 5570, margin: 0.13, peak: 10, amplitude: 0.04, report: 67 },
	wall: { revenue: 2740, margin: 0.09, peak: 9, amplitude: 0.07, report: 69 },
	star: { revenue: 1870, margin: 0.16, peak: 8, amplitude: 0.12, report: 71 },
	stage: { revenue: 2950, margin: 0.2, peak: 6, amplitude: 0.15, report: 73 },
	space: { revenue: 3170, margin: 0.08, peak: 5, amplitude: 0.03, report: 75 },
	signal: { revenue: 6270, margin: 0.17, peak: 9, amplitude: 0.04, report: 84 },
	ice: { revenue: 1130, margin: 0.06, peak: 5, amplitude: 0.11, report: 86 },
	gear: { revenue: 2350, margin: 0.12, peak: 4, amplitude: 0.08, report: 88 },
};

type Story = {
	targets: Id[]; headline: string; impact: number; mood: number;
	duration: number; confused?: Id; follow?: Story;
};
const stories: Story[] = [
	{ targets: ['hanbit'], headline: '한빛전자, 서버용 칩 공급 확대', impact: .09, mood: .24, duration: 18, confused: 'moon',
		follow: { targets:['core'], headline:'한빛전자 증산에 미세코어 부품 납품 확대', impact:.055, mood:.12, duration:12 } },
	{ targets: ['core','hanbit'], headline: '반도체 수출 둔화…고객사 재고 조정', impact: -.06, mood: -.16, duration: 15 },
	{ targets: ['square'], headline: '네모소프트 신작, 첫 주 이용자 예상 하회', impact: -.1, mood: -.25, duration: 22,
		follow: { targets:['moon'], headline:'네모소프트 이용자 이탈…달빛게임즈 유입 증가', impact:.06, mood:.13, duration:14 } },
	{ targets: ['orbit'], headline: '오빗코인 결제 가맹점 확대 발표', impact: 0, mood: .27, duration: 8 },
	{ targets: ['orbit'], headline: '가상 거래소 출금 지연…오빗코인 이용자 불안', impact: 0, mood: -.28, duration: 7 },
	{ targets: ['moon'], headline: '달빛게임즈, 해외 앱 매출 상위권 진입', impact: .12, mood: .23, duration: 19 },
	{ targets: ['snow','meal'], headline: '곡물 가격 상승으로 식품업계 수익성 악화', impact: -.08, mood: -.14, duration: 24,
		follow: { targets:['meal'], headline:'하루한끼, 원가 부담에 공급가 인상 합의', impact:.045, mood:.08, duration:12 } },
	{ targets: ['wave','east'], headline: '선박 교체 수요 증가…조선사 견적 문의 늘어', impact: .06, mood: .14, duration: 20 }
];
const sectorStories: Story[] = [
	{ targets:['winter','frost'], headline:'가전 교체 지원 확대…예약 주문 증가', impact:.08, mood:.15, duration:18 },
	{ targets:['bloom','cell'], headline:'제약사 공동 유통망 가동…물류비 절감 기대', impact:.07, mood:.13, duration:19 },
	{ targets:['level','land'], headline:'신규 주택 착공 지연…건설사 매출 전망 하향', impact:-.09, mood:-.19, duration:21 },
	{ targets:['silver','maru'], headline:'대출 연체율 상승…금융사 충당금 부담', impact:-.07, mood:-.15, duration:17 },
	{ targets:['cloud','miles'], headline:'국제선 증편…휴양지 여행 예약 증가', impact:.13, mood:.18, duration:14 },
	{ targets:['power','tide'], headline:'전력 수요 급증…발전 설비 가동률 상승', impact:.08, mood:.16, duration:12 },
	{ targets:['store','cargo'], headline:'온라인 특판 흥행에 택배 물량 급증', impact:.06, mood:.14, duration:9 },
	{ targets:['shield','wall'], headline:'방산업계 해외 계약 심사 연기', impact:-.06, mood:-.16, duration:22 },
	{ targets:['stage','star'], headline:'달빛엔터와 별자리미디어 공동 공연 매진', impact:.1, mood:.23, duration:14, confused:'moon' },
	{ targets:['space','signal'], headline:'신규 통신 위성 서비스 일정 지연', impact:-.1, mood:-.18, duration:18 },
	{ targets:['ice','gear'], headline:'공장 자동화 발주 확대…산업재 수요 회복', impact:.07, mood:.12, duration:16 },
	{ targets:['pulse','nova'], headline:'코인 결제 서비스 점검 장기화', impact:0, mood:-.2, duration:8 },
	{ targets:['nova','pulse'], headline:'신규 가상 상점에서 코인 결제 지원', impact:0, mood:.19, duration:9 }
];
const heat: Story = { targets: ['snow'], confused:'ice', headline: '폭염 장기화…설빙식품 냉과 판매 급증', impact: .16, mood: .2, duration: 14 };
const climates = [
	{ name:'공포', pressure:-.13 }, { name:'약세', pressure:-.06 },
	{ name:'중립', pressure:0 }, { name:'강세', pressure:.06 }, { name:'과열', pressure:.13 }
];
type Event = Story & { day: number; kind: string; strength?: number; confidence?: number };
export const ticksPerDay = 25;
export function dateLabel(day: number) {
	return `${Math.floor(day / 360)+1}년 ${Math.floor(day % 360 / 30)+1}월 ${day % 30+1}일`;
}

export class Economy {
	private random: () => number;
	private financialRandom: () => number;
	private climateRandom: () => number;
	private climate = 2;
	private nextClimate = 0;
	private nextStory = 1;
	private previousStory?: Story;
	private expectations = new Map<Id,number>();
	private day = 0;
	private pending: Event[] = [];
	private active: Event[] = [];
	private news: Event[] = [];
	private contracts = new Map<Id, boolean>();
	private reports = new Map<Id, number>();

	constructor(seed = defaults.seed) {
		this.random = stream(seed,101);
		this.financialRandom = stream(seed,202);
		this.climateRandom = stream(seed,303);
		this.climate = 1 + Math.floor(this.climateRandom()*3);
		this.nextClimate = 8 + Math.floor(this.climateRandom()*12);
		for (const [id] of listings) if (companies[id]?.contract) this.contracts.set(id,true);
	}

	private schedule(story:Story, kind:string, delay:number) {
		const strength = .5 + this.random();
		const confidence = .45 + .55*this.random();
		this.pending.push({
			...story, day:this.day+delay, kind, strength, confidence,
			impact:story.impact*strength*confidence,
			mood:story.mood*strength,
			duration:Math.max(1, Math.round(story.duration*(.65+.7*this.random())))
		});
	}

	private publish(event: Event) {
		this.news.unshift(event);
		this.news.length = Math.min(60,this.news.length);
		if (event.duration) this.active.push(event);
	}

	advanceDay() {
		const day = ++this.day;
		this.active = this.active.filter(e => day < e.day + e.duration);
		if (day === this.nextClimate) {
			const direction = this.climate === 0 ? 1 : this.climate === 4 ? -1 : this.climateRandom()<.5 ? -1 : 1;
			this.climate += direction;
			this.nextClimate = day + 10 + Math.floor(this.climateRandom()*16);
		}
		if (day === this.nextStory) {
			const summer = day % 360 >= 150 && day % 360 < 240;
			const pool = day>10 && this.random()<.6 ? sectorStories : stories;
			const choices = pool.filter(item => item !== this.previousStory);
			const story = summer && this.previousStory !== heat && this.random() < .35
				? heat : choices[Math.floor(this.random()*choices.length)];
			this.previousStory = story;
			this.schedule(story,'속보',1);
			this.nextStory = day + 4 + Math.floor(this.random()*6);
		}
		for (const event of this.pending.filter(e => e.day === day)) {
			this.publish(event);
			if (event.kind==='정정') this.active.push({ ...event, targets:[event.targets[0]], duration:3 });
			if (event.follow && this.random() < (event.confidence ?? 1)) {
				this.schedule(event.follow,'후속',4+Math.floor(this.random()*5));
			}
			if (event.confused) {
				this.pending.push({ day:day+3, kind:'정정', targets:[event.confused, ...event.targets],
					headline:`${listings.find(row=>row[0]===event.confused)![1]}, ${listings.find(row=>row[0]===event.targets[0])![1]} 관련 보도와 무관`,
					impact:0, mood:0, duration:0 });
			}
		}
		this.pending = this.pending.filter(e => e.day > day);
		for (const [id,name] of listings) {
			const profile = companies[id];
			if (!profile) continue;
			const contract = profile.contract;
			if (contract && (day-contract.review)%180 === 0) {
				const renewed = this.financialRandom() < contract.renewal;
				this.contracts.set(id,renewed);
				this.publish({ day, kind:'계약', targets:[id], impact:0, duration:8, mood:renewed ? .19 : -.2,
					headline:`${name}, 선박 공급 계약 ${renewed?'확보':'협상 결렬'} · 분기 ${contract.revenue}억 원 규모` });
			}
			if ((day+7-profile.report)%90 === 0) {
				// Expectations depend on public news and mood, not the future report draw.
				const belief = this.view(id).sentiment*.3 + (this.financialRandom()-.5)*.18;
				const premium = Math.max(-.16,Math.min(.16,belief));
				this.expectations.set(id,premium);
				this.publish({day,kind:'전망',targets:[id],impact:0,mood:0,duration:0,
					headline:`${name}, 실적 발표 일주일 앞두고 ${premium>0?'기대감 확산':'실적 우려'}`});
			}
			if ((day-profile.report)%90 === 0) {
				const forecast = this.view(id).profit!;
				const premium = this.expectations.get(id) ?? 0;
				this.expectations.delete(id);
				const surprise = this.financialRandom()*.36-.18;
				const actual = Math.round(forecast*(1+surprise));
				this.reports.set(id,actual);
				this.publish({ day, kind:'실적', targets:[id], duration:90, impact:surprise*.4, mood:0,
					headline:`${name} 분기 영업이익 ${actual}억 원 · 예상 ${forecast}억 원` });
				// Short-lived repricing relative to the pre-report expectation.
				this.active.push({day,kind:'실적 반응',targets:[id],duration:6,impact:0,
					mood:(surprise-premium)*1.6,headline:''});
			}
		}
	}

	view(id: Id) {
		const p = companies[id];
		const month = Math.floor(this.day%360/30)+1;
		const seasonal = p ? p.amplitude*Math.cos((month-p.peak)*Math.PI/6) : 0;
		const expectation = this.expectations.get(id) ?? 0;
		const pressure = climates[this.climate].pressure;
		let impact = 0, sentiment = expectation*1.4;
		let attention = 0, confusion = 0;
		for (const e of this.active) {
			const age = this.day-e.day;
			if (e.targets.includes(id)) {
				if (e.kind==='정정') confusion -= .12*(1-age/e.duration);
				impact += e.impact;
				const decay = 1-age/e.duration;
				sentiment += e.mood*decay;
				attention += Math.abs(e.mood)*decay;
			} else if (e.confused === id && age < 3) {
				// Mistaken retail demand ends on correction. No earnings effect.
				confusion += e.mood*.6;
				sentiment += e.mood*.6;
			}
		}
		const contract = p?.contract;
		const loss = p && contract && !this.contracts.get(id) ? contract.revenue/p.revenue : 0;
		const revenue = p ? Math.round(p.revenue*(1+seasonal-loss)) : null;
		const profit = p && revenue ? Math.round(revenue*p.margin*(1+impact)) : null;
		const next = (first:number, period:number) => first + Math.max(0,Math.floor((this.day-first)/period)+1)*period;
		return { revenue, profit, lastProfit:this.reports.get(id), report:p ? next(p.report,90) : null,
			review:contract ? next(contract.review,180) : null, contracted:this.contracts.get(id),
			expectation, outlook:(seasonal+impact-loss)*.35, sentiment, pressure,
			confusion, attention:Math.min(1,attention*3) };
	}

	snapshot() {
		return { day:this.day, climate:climates[this.climate].name, companies:listings.map(([id])=>this.view(id)),
			news:this.news.map(({day,kind,headline,targets,strength,confidence})=>({
				day,kind,headline,targets:[...targets],
				strength:strength===undefined ? undefined : strength<.83?'약':strength<1.17?'중':'강',
				confidence:confidence===undefined ? undefined : Math.round(confidence*100)
			})) };
	}
}

export function createGame(seed = defaults.seed, dayTicks = ticksPerDay) {
	if (!Number.isSafeInteger(dayTicks) || dayTicks < ticksPerDay) throw Error('Invalid day length');
	const economy = new Economy(seed);
	const wallet={cash:defaults.playerCash,reservedCash:0};
	const instruments = createMarket(0,seed,wallet);
	const margin = new MarginAccount(wallet,instruments);
	let tick = 0;
	let state = economy.snapshot();
	for (let i=1; i<=defaults.warmup; i++) {
		if (i%ticksPerDay===0) {
			economy.advanceDay();
			state=economy.snapshot();
		}
		instruments.forEach((item,i)=>item.sim.step(state.companies[i]));
	}
	let minute=540, open=weekday(state.day);
	function step() {
		const next = (540 + Math.floor(++tick * 1440/dayTicks))%1440;
		if (next<minute) {
			economy.advanceDay();
			state=economy.snapshot();
			for (const item of instruments) if (item.coin) item.sim.cancelOrders('장 마감 만료');
		}
		minute=next;
		const wasOpen=open;
		open=weekday(state.day) && minute>=540 && minute<930;
		if (wasOpen!==open) for (const item of instruments) if (!item.coin) item.sim.setOpen(open);
		margin.check(state.day,open);
		instruments.forEach((item,i)=>item.sim.step(state.companies[i]));
		margin.check(state.day,open);
	}
	for (const item of instruments) item.opening = item.sim.summary().price;
	function publicState() {
		return { minute,open,day:state.day, climate:state.climate, news:state.news,
			companies:state.companies.map(({outlook, sentiment, pressure, attention, confusion, ...financials})=>financials) };
	}
	return { instruments, step, snapshot: publicState, risk:()=>margin.snapshot(), repay:()=>margin.repay(),
		marginBuy:(index:number,quantity:number,requestId:string)=>margin.buy(index,quantity,requestId,state.day,open) };
}
