export const HTML_ARTIFACT_INTERACTION = 'yan-artifact-interaction'
export const HTML_ARTIFACT_STATE_MAX_BYTES = 64 * 1024

export function readArtifactInteractionState(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > HTML_ARTIFACT_STATE_MAX_BYTES || new TextEncoder().encode(value).length > HTML_ARTIFACT_STATE_MAX_BYTES) return null
  try {
    JSON.parse(value)
    return value
  } catch {
    return null
  }
}

export function artifactInteractionRuntime(): string {
  return `(function(){
var parent=window.parent, channel=${JSON.stringify(HTML_ARTIFACT_INTERACTION)}, nonce=location.hostname, max=${HTML_ARTIFACT_STATE_MAX_BYTES};
var generation=null, state=null, lastHeight=0, pending=false;
function post(type,fields){parent.postMessage(Object.assign({type:type,yanGeneration:generation},fields),'*')}
window.inkstoneSaveState=function(value){
  try{var json=JSON.stringify(value);if(typeof json!=='string'||json.length>max||new TextEncoder().encode(json).length>max)return;
    state=json;if(generation!==null)post('state',{text:state});
  }catch(_){}
};
function measure(){
  if(pending)return;pending=true;
  requestAnimationFrame(function(){pending=false;var body=document.body;if(!body)return;
    var rect=body.getBoundingClientRect(), css=getComputedStyle(body);
    var h=Math.ceil(rect.top+Math.max(rect.height,body.scrollHeight)+(parseFloat(css.marginBottom)||0)+window.scrollY);
    if(h>0&&h!==lastHeight){lastHeight=h;post('height',{h:h});}
  });
}
addEventListener('message',function(e){
  var d=e.data;if(e.source!==parent||!d||d[channel]!==nonce)return;
  if(d.action==='inline'&&generation===null&&Number.isSafeInteger(d.generation)){
    generation=d.generation;if(state!==null)post('state',{text:state});
    if(document.body){new ResizeObserver(measure).observe(document.body);measure();}
    addEventListener('resize',measure);
  }else if(d.action==='restore'&&typeof d.state==='string'&&d.state.length<=max&&new TextEncoder().encode(d.state).length<=max){
    try{var value=JSON.parse(d.state);state=d.state;dispatchEvent(new CustomEvent('inkstone:restore',{detail:value}));}catch(_){}
  }
});
})();`
}
