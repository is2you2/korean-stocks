import { Simulation, defaults } from './simulation.ts';

// ID, display name, industry, reference price, shares per quote level.
export const listings = [
	['hanbit', '한빛전자', '반도체', 10000, 20],
	['core', '미세코어', '반도체', 63000, 42],
	['snow', '설빙식품', '식품', 3700, 12],
	['meal', '하루한끼', '식품', 12800, 26],
	['wave', '큰파도조선', '조선', 32400, 18],
	['east', '동해중공업', '조선', 216000, 36],
	['moon', '달빛게임즈', '게임', 82000, 32],
	['square', '네모소프트', '게임', 6500, 10],
	['winter', '온겨울', '생활가전', 14600, 16],
	['frost', '서리가전', '생활가전', 38200, 35],
	['bloom', '봄날바이오', '제약', 73500, 12],
	['cell', '세포정원', '제약', 18900, 9],
	['level', '수평건설', '건설', 23600, 24],
	['land', '너른대지', '건설', 8800, 11],
	['silver', '은빛금융', '금융', 55200, 50],
	['maru', '마루캐피탈', '금융', 13200, 19],
	['cloud', '구름항공', '여행·항공', 28900, 29],
	['miles', '먼길여행', '여행·항공', 5750, 9],
	['power', '새빛전력', '에너지', 74800, 45],
	['tide', '파동에너지', '에너지', 9700, 15],
	['store', '하루상점', '유통', 4250, 17],
	['cargo', '바로물류', '유통', 33800, 30],
	['shield', '방패정밀', '방산', 117000, 27],
	['wall', '철벽시스템', '방산', 45700, 12],
	['star', '별자리미디어', '엔터', 22300, 21],
	['stage', '달빛엔터', '엔터', 86400, 13],
	['space', '궤도연구', '우주·통신', 164000, 10],
	['signal', '신호우주', '우주·통신', 47600, 40],
	['ice', '설빙엔지니어링', '산업재', 1920, 10],
	['gear', '정밀기계공방', '산업재', 25200, 28],
	['orbit', '오빗코인', '가상화폐', 2700, 20],
	['pulse', '펄스코인', '가상화폐', 940, 44],
	['nova', '노바코인', '가상화폐', 15600, 10],
] as const;

export function createMarket(warmup = defaults.warmup, seed = defaults.seed,
	wallet = { cash: defaults.playerCash, reservedCash: 0 }) {
	const bots = new Map<string,{id:number;wallet:typeof wallet}>();
	// Each sector has one independently funded investor across its instruments.
	for (const [,,sector,reference] of listings) {
		const bot = bots.get(sector) ?? {id:bots.size,wallet:{cash:0,reservedCash:0}};
		bot.wallet.cash += 2*Math.floor(defaults.agentShares/10)*reference;
		bots.set(sector,bot);
	}
	return listings.map(([id, name, sector, reference, depth], index) => {
		const coin = sector === '가상화폐';
		const bot = bots.get(sector)!;
		const spread = depth <= 12 ? 3 : depth >= 35 ? 1 : 2;
		const sim = new Simulation({ reference, depth, spread, warmup, seed: (seed + index * 7919) >>> 0 },
			wallet, coin, bot);
		return { id, name, sector, coin, sim, depth, bot:bot.id, opening: sim.summary().price };
	});
}
