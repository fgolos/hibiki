const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function attemptKeys(id,jobId,batches,transport){
  if(!uuid.test(id)||!uuid.test(jobId)||!Number.isInteger(batches)||batches<1||batches>200||
    !['rest','speech-sdk'].includes(transport))throw Error('Episode render metadata is invalid; deletion paused');
  const base=`${id.toLowerCase()}/${jobId.toLowerCase()}`;
  const parts=[];
  for(let i=0;i<batches;i++){
    parts.push(`render-parts/${base}/${i}.wav`);
    if(transport==='speech-sdk'){
      parts.push(`render-parts/${base}/${i}.json`,`render-evidence/${base}/${i}.bin`,`render-evidence/${base}/${i}.json`);
    }
  }
  return {
    candidate:`episodes/${base}.mp3`,
    legacyCandidate:`episodes/${base}.wav`,
    parts
  };
}

export function validPublishedKey(id,key){
  if(!uuid.test(id)||typeof key!=='string')return false;
  const prefix=`episodes/${id.toLowerCase()}/`;
  if(!key.startsWith(prefix))return false;
  const extension=key.endsWith('.mp3')?'.mp3':key.endsWith('.wav')?'.wav':null;
  if(!extension)return false;
  const name=key.slice(prefix.length,-extension.length);
  return uuid.test(name)||/^[1-9]\d{0,9}$/.test(name);
}
