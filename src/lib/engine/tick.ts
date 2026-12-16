// KRX ordinary shares. At a boundary the lower price band sets the downward step.
export function tickSize(price: number) {
	if (price < 2_000) return 1;
	if (price < 5_000) return 5;
	if (price < 20_000) return 10;
	if (price < 50_000) return 50;
	if (price < 200_000) return 100;
	if (price < 500_000) return 500;
	return 1_000;
}

export function nextPrice(price: number, direction: 1 | -1) {
	const unit = tickSize(direction === 1 ? price : price - 1);
	return Math.max(1, (direction === 1 ? Math.floor(price / unit) + 1 : Math.ceil(price / unit) - 1) * unit);
}
