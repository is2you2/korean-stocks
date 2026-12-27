export type RoomInfo={peerId:string;hostId:string;playerNumber:number;rtcConfiguration:RTCConfiguration;joinUrls:string[];name?:string};
export type BridgeEvent={open?:boolean;type:string;peerId:string;from:string;data:{type:string;description?:RTCSessionDescriptionInit;candidate?:RTCIceCandidateInit};name?:string;text?:string;message?:string;reason?:string;rtcConfiguration:RTCConfiguration};
export function connectEmberModule(timeout?:number):Promise<{
	request(method:'open-local'|'join',params?:unknown):Promise<RoomInfo>;
	request(method:string,params?:unknown):Promise<unknown>;
	send(to:string,data:unknown):boolean;
	onEvent(callback:(event:BridgeEvent)=>void):()=>void;
	toast:{show(message:string,options?:{lifetime?:number;progress?:number;alert?:boolean}):Promise<boolean>;remove():Promise<boolean>};
	qr:{svg(content:string,options?:{size?:number;padding?:number;ecl?:'L'|'M'|'Q'|'H';color?:string;background?:string}):Promise<string>};
	chat:{open():Promise<unknown>;publish(message:unknown):Promise<unknown>};
	dispose():void;
}>;
