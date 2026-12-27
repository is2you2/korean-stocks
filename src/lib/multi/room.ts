import {connectEmberModule,type BridgeEvent,type RoomInfo} from '../../../works/remote-play-sdk.js';
import type {View,Request,Settings,Frame,diff} from './protocol.ts';

type Chat={from:number;name:string;text:string;timestamp:string};
export type Packet=
	| {type:'view';view:View}
	| {type:'action';request:Request}
	| {type:'reply';message:string}
	| {type:'state';patch:ReturnType<typeof diff>}
	| {type:'lobby';names:string[];self:number;settings:Settings}
	| {type:'pause';paused:boolean;count:number}
	| {type:'say';text:string}
	| {type:'chat';record:Chat};
type Hooks={
	connected:(id:string)=>void;
	profile:()=>void;
	overlay:(open:boolean)=>void;
	left:(id:string)=>void;
	receive:(id:string,p:Packet)=>void;
	error:(reason:string)=>void;
	closed:(reason:string)=>void;
};
type Peer={
	pc:RTCPeerConnection; channel?:RTCDataChannel; slot:number; ice:RTCIceCandidateInit[];
	view:View; last?:Frame; seq:number; chat:number; since:number; requests:number;
	timer?:number;
};
const descriptor={version:1,id:'korean-stocks',title:'가상 거래소',controls:[],inputSettings:false,chat:true};
export class Room {
	private api?:Awaited<ReturnType<typeof connectEmberModule>>;
	private info?:RoomInfo;
	private hooks:Hooks;
	private names=new Map<string,string>();

	private timer?:number;
	private disposed=false;
	private chatTime=0;
	peers=new Map<string,Peer>();
	guest=false;

	constructor(hooks:Hooks){this.hooks=hooks}
	async connect(guest:boolean){
		const api=await connectEmberModule();
		if(this.disposed){api.dispose();return}
		this.api=api;
		api.onEvent(e=>this.event(e).catch(err=>this.hooks.error(String(err))));
		if(!guest)await api.request('describe',{descriptor});
	}
	async enter(guest:boolean){
		if(!this.api)throw Error('엠버 모듈에서 실행해 주세요.');
		this.guest=guest;
		const url=new URL(location.pathname,location.origin);
		url.searchParams.set('participant','1');
		const roomId=Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>n.toString(16).padStart(2,'0')).join('');
		try{
			const info=guest?await this.api.request('join'):await this.api.request('open-local',{roomId,descriptor,url:url.href});
			this.info=info;
			if(guest){
				const hello=()=>this.api?.send(info.hostId,{type:'stocks-hello'});
				hello();
				this.timer=window.setInterval(hello,1500);
				window.setTimeout(()=>{
					if(this.info===info && this.peers.get(info.hostId)?.channel?.readyState!=='open')this.end('호스트 연결 시간 초과');
				},20000);
			}
			return info.joinUrls?.[0]??'';
		}catch(error){
			await this.api.request('close').catch(()=>{});
			throw error;
		}
	}
	async showToast(message:string){
		try{
			return await this.api?.toast.show(message,{lifetime:3000})===true;
		}catch{
			return false;
		}
	}
	async invitationQr(content:string){
		if(!this.api || !content || this.guest)throw Error('초대 링크가 없습니다.');
		const svg=await this.api.qr.svg(content,{size:320,padding:4,ecl:'M'});
		if(typeof svg!=='string'||!svg.trim())throw Error('QR 응답 오류');
		return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
	}
	name(id:string){
		if(id==='player')return this.names.get(this.info?.peerId??'')||this.info?.name||'호스트';
		return this.names.get(id)||'참가자 '+((this.peers.get(id)?.slot??0)+1);
	}
	private async offer(id:string,peer:Peer,restart=false){
		const pc=peer.pc;
		await pc.setLocalDescription(await pc.createOffer({iceRestart:restart}));
		this.api?.send(id,{type:'stocks-sdp',description:pc.localDescription?.toJSON()});
	}
	private create(id:string){
		const pc=new RTCPeerConnection(this.info!.rtcConfiguration);
		let slot=1;
		while([...this.peers.values()].some(p=>p.slot===slot))slot++;
		const peer:Peer={pc,slot,view:{index:1,period:'일'},seq:0,ice:[],chat:0,since:0,requests:0};
		this.peers.set(id,peer);
		pc.onicecandidate=e=>{if(e.candidate)this.api?.send(id,{type:'stocks-ice',candidate:e.candidate.toJSON()})};
		const drop=()=>{if(this.peers.get(id)===peer)this.remove(id)};
		peer.timer=window.setTimeout(drop,20000);
		pc.onconnectionstatechange=()=>{
			if(pc.connectionState==='failed')drop();
			if(pc.connectionState==='disconnected')peer.timer=window.setTimeout(drop,10000);
			if(pc.connectionState==='connected' && peer.channel?.readyState==='open')clearTimeout(peer.timer);
		};
		const bind=(channel:RTCDataChannel)=>{
			if(peer.channel || channel.label!=='stocks-v1'){channel.close();return}
			peer.channel=channel;
			channel.onopen=()=>{
				clearTimeout(peer.timer);
				clearInterval(this.timer);
				this.hooks.connected(id);
			};
			channel.onclose=drop;
			let pending='';
			channel.onmessage=({data})=>{
				if(this.peers.get(id)!==peer || typeof data!=='string'||data.length>12001)return drop();
				const now=Date.now();
				if(!this.guest){
					if(now-peer.since>1000){peer.since=now;peer.requests=0}
					if(++peer.requests>40||data[0]!=='!')return drop();
				}
				pending+=data.slice(1);
				if(pending.length>8_000_000)return drop();
				if(data[0]!== '!')return;
				let packet:Packet;
				try{packet=JSON.parse(pending)}catch{return drop()}
				pending='';
				if(!packet||typeof packet.type!=='string')return;
				if(packet.type==='say'&&!this.guest)this.publish(id,packet.text);
				else if(packet.type==='chat'&&this.guest)this.api?.chat.publish(packet.record).catch(()=>{});
				else this.hooks.receive(id,packet);
			};
		};
		if(this.guest)pc.ondatachannel=e=>bind(e.channel);
		else bind(pc.createDataChannel('stocks-v1',{ordered:true}));
		return peer;
	}
	private async event(e:BridgeEvent){
		const id=e.peerId;
		if(e.type==='rp:participant-name'||e.type==='rp:participant-joined'){
			this.names.set(id,typeof e.name==='string'?e.name.slice(0,40):'');
			if(this.info && !this.guest)this.hooks.profile();
			return;
		}
		if(!this.info)return;
		if(e.type==='chat-focus')return this.hooks.overlay(e.open===true);
		if(e.type==='rp:closed')return this.end(e.reason||'방 연결이 종료되었습니다.');
		if(e.type==='rp:error')return this.hooks.error(e.message||'엠버 연결 오류');
		if(e.type==='rp:peer-left'||e.type==='rp:participant-left'){
			this.names.delete(id);
			if(this.guest && id===this.info.hostId)return this.end('호스트가 퇴장했습니다.');
			return this.remove(id);
		}
		if(e.type==='configuration'){
			this.info.rtcConfiguration=e.rtcConfiguration;
			for(const [key,peer] of this.peers){
				peer.pc.setConfiguration(e.rtcConfiguration);
				if(!this.guest)await this.offer(key,peer,true);
			}
		}
		if(e.type==='chat-send' && e.text){
			if(this.guest)this.sendHost({type:'say',text:e.text.slice(0,1000)});
			else this.publish('player',e.text);
		}
		if(e.type!=='rp:data'||!e.data||!e.from||e.from===this.info.peerId)return;
		const {from,data}=e;
		if(this.guest && from!==this.info.hostId)return;
		let peer=this.peers.get(from);
		if(!this.guest && data.type==='stocks-hello' && !peer && this.peers.size<15){
			return this.offer(from,this.create(from));
		}
		if(this.guest && !peer && ['stocks-sdp','stocks-ice'].includes(data.type))peer=this.create(from);
		if(!peer)return;
		const {pc}=peer;
		if(data.type==='stocks-ice' && data.candidate){
			if(pc.remoteDescription)await pc.addIceCandidate(data.candidate);
			else if(peer.ice.length<100)peer.ice.push(data.candidate);
		}
		if(data.type==='stocks-sdp' && data.description?.type===(this.guest?'offer':'answer')){
			await pc.setRemoteDescription(data.description);
			for(const candidate of peer.ice.splice(0))await pc.addIceCandidate(candidate);
			if(this.guest){
				await pc.setLocalDescription(await pc.createAnswer());
				this.api?.send(from,{type:'stocks-sdp',description:pc.localDescription?.toJSON()});
			}
		}
	}
	send(id:string,p:Packet){
		const ch=this.peers.get(id)?.channel;
		if(ch?.readyState!=='open')return false;
		// One packet can span multiple ordered SCTP messages. Keep surrogate
		// pairs together so UTF-8 encoding never changes names or chat text.
		const data=JSON.stringify(p).replace(/[\uD800-\uDFFF]/g,c=>'\\u'+c.charCodeAt(0).toString(16));
		for(let i=0;i<data.length;i+=12000){
			try{ch.send((i+12000>=data.length?'!':'+')+data.slice(i,i+12000))}
			catch{ch.close();return false}
		}
		return true;
	}
	sendHost(p:Packet){return this.info && this.send(this.info.hostId,p)}
	broadcast(p:Packet){for(const id of this.peers.keys())this.send(id,p)}
	chat(){this.api?.chat.open().catch(e=>this.hooks.error(String(e)))}
	private publish(id:string,text:string){
		const peer=this.peers.get(id),now=Date.now();
		if(typeof text!=='string'||!text.trim()||now-(peer?.chat??this.chatTime)<700)return;
		if(peer)peer.chat=now;else this.chatTime=now;
		const record={from:peer?.slot??0,name:this.name(id),text:text.trim().slice(0,1000),timestamp:new Date().toISOString()};
		this.api?.chat.publish(record).catch(()=>{});
		this.broadcast({type:'chat',record});
	}
	private remove(id:string){
		const peer=this.peers.get(id);
		if(!peer)return;
		this.peers.delete(id);
		clearTimeout(peer.timer);
		peer.channel?.close();peer.pc.close();
		this.names.delete(id);
		if(this.guest)this.end('호스트와 연결이 끊어졌습니다.');
		else this.hooks.left(id);
	}
	private end(reason:string){
		if(!this.disposed && this.info)this.api?.request('close').catch(()=>{});
		this.info=undefined;
		clearInterval(this.timer);
		for(const p of this.peers.values()){
			clearTimeout(p.timer);p.channel?.close();p.pc.close();
		}
		this.peers.clear();
		this.hooks.closed(reason);
	}
	dispose(){
		this.disposed=true;
		this.end('');
		this.api?.dispose();
	}
}
