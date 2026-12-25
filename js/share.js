import { getSelectedPhotoFiles, clearSelectedPhotoFiles, loadSharedPhoto } from './photos.js';

const BUCKET='christmas-media';
const KEY_URL='christmas-share-project-url';
const KEY_PUBLIC='christmas-share-publishable-key';
let musicFile=null;
let player=null;

function credentials(){
 let url=localStorage.getItem(KEY_URL)||'';
 let key=localStorage.getItem(KEY_PUBLIC)||'';
 if(!url||!key){
  url=prompt('首次使用请输入 Supabase Project URL（https://xxxx.supabase.co）',url||'');
  if(!url)return null;
  key=prompt('请输入 Supabase Publishable Key',key||'');
  if(!key)return null;
  url=url.trim().replace(/\/rest\/v1\/?$/,'').replace(/\/+$/,'');
  if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)||!key.startsWith('sb_publishable_')){alert('Project URL 或 Publishable Key 格式不正确');return null}
  localStorage.setItem(KEY_URL,url);localStorage.setItem(KEY_PUBLIC,key);
 }
 return {url,key};
}
async function uploadFile(cfg,path,file){
 const res=await fetch(cfg.url+'/storage/v1/object/'+BUCKET+'/'+path,{method:'POST',headers:{apikey:cfg.key,Authorization:'Bearer '+cfg.key,'Content-Type':file.type||'application/octet-stream','x-upsert':'false'},body:file});
 if(!res.ok)throw new Error('上传失败 '+file.name+'：'+(await res.text()).slice(0,180));
 return cfg.url+'/storage/v1/object/public/'+BUCKET+'/'+path;
}
async function getJSON(cfg,path){
 const r=await fetch(cfg.url+'/storage/v1/object/public/'+BUCKET+'/'+path);
 if(!r.ok)throw new Error('分享内容不存在或无法读取');
 return r.json();
}
function setPlayer(url){
 if(player){player.pause();player.remove()}
 player=new Audio(url);player.loop=true;player.preload='none';
 const b=document.getElementById('music-toggle');b.hidden=false;b.textContent='▶ 播放音乐';
 b.onclick=async()=>{try{if(player.paused){await player.play();b.textContent='Ⅱ 暂停音乐'}else{player.pause();b.textContent='▶ 播放音乐'}}catch(e){alert('音乐播放失败，请再次点击播放')}}; 
}
export function initSharing(){
 const pick=document.getElementById('music-input');
 pick.addEventListener('change',()=>{musicFile=pick.files?.[0]||null;document.getElementById('music-name').textContent=musicFile?'已选择：'+musicFile.name:'尚未选择音乐';if(musicFile)setPlayer(URL.createObjectURL(musicFile));});
 document.getElementById('music-pick').addEventListener('click',()=>pick.click());
 document.getElementById('share-btn').addEventListener('click',createShare);
 const id=new URLSearchParams(location.search).get('share');
 if(id)loadShare(id).catch(e=>alert('加载分享失败：'+e.message));
}
async function createShare(){
 const photos=getSelectedPhotoFiles();
 if(!photos.length&&!musicFile){alert('请先添加至少一张照片或一首音乐，再生成分享链接。');return}
 const cfg=credentials();if(!cfg)return;
 const btn=document.getElementById('share-btn');btn.disabled=true;btn.textContent='正在上传…';
 try{
  const id=crypto.randomUUID(),folder=id;
  const photoUrls=[];
  for(let i=0;i<photos.length;i++){const f=photos[i],ext=(f.name.split('.').pop()||'jpg').replace(/[^a-z0-9]/gi,'');photoUrls.push(await uploadFile(cfg,folder+'/photo-'+i+'.'+ext,f))}
  let musicUrl=null;
  if(musicFile){const ext=(musicFile.name.split('.').pop()||'mp3').replace(/[^a-z0-9]/gi,'');musicUrl=await uploadFile(cfg,folder+'/music.'+ext,musicFile)}
  const manifest=new Blob([JSON.stringify({photos:photoUrls,music:musicUrl,createdAt:new Date().toISOString()})],{type:'application/json'});
  await uploadFile(cfg,folder+'/manifest.json',manifest);
  clearSelectedPhotoFiles();musicFile=null;pickReset();
  const link=location.origin+location.pathname+'?share='+id;
  try{await navigator.clipboard.writeText(link);alert('分享链接已生成并复制：\n'+link)}catch{prompt('复制这个分享链接发给好友：',link)}
 }catch(e){console.error(e);alert('生成分享链接失败：'+e.message)}
 finally{btn.disabled=false;btn.textContent='↗ 生成分享链接'}
}
function pickReset(){document.getElementById('music-input').value='';document.getElementById('music-name').textContent='尚未选择音乐'}
async function loadShare(id){
 const cfg=credentials();if(!cfg)return;
 const data=await getJSON(cfg,id+'/manifest.json');
 for(const url of (data.photos||[]))await loadSharedPhoto(url);
 if(data.music)setPlayer(data.music);
 document.getElementById('share-status').textContent='已加载好友分享的照片与音乐';
}
