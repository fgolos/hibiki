// Presentation-only formatting. Never change the stored script or the audio.
export function formatDuration(ms) {
  if (ms == null || ms === '' || !Number.isFinite(Number(ms)) || Number(ms) < 0) return '';
  const seconds = Math.round(Number(ms) / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
}
export function formatGeneratedAt(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'
  }).format(date);
}
const normal = s => s.normalize('NFC').trim().replace(/\s+/g,' ').toLocaleLowerCase('ru');
// Merge only exact adjacent repeats of a displayed translation. Preserve intentional
// repetitions elsewhere and all additional commentary. No fuzzy text matching.
export function transcriptBlocks(utterances) {
  const rows=[];
  for(let i=0;i<utterances.length;i++){
    const u=utterances[i], next=utterances[i+1];
    if(u.locale==='ru-RU' && next?.locale==='ja-JP' && next.translation && normal(u.text)===normal(next.translation)){
      rows.push({...u});
      rows.push({...next,translation:undefined});
      i++;continue;
    }
    if(u.locale==='ja-JP' && u.translation && next?.locale==='ru-RU' && !next.translation){
      const translation=u.translation.trim(), spoken=next.text.trim();
      const a=normal(translation),b=normal(spoken);
      // Prefix matching across a sentence boundary only; never hide a different sentence.
      if(b===a || (b.startsWith(a+' ') && /[.!?…]$/.test(a))){
        const rest=spoken.slice(translation.length).trim();
        // Only slice raw text if the prefix is also identical ignoring case.
        if(normal(spoken.slice(0,translation.length))===a){
          rows.push({...u,utteranceIds:[u.id,next.id].filter(id=>typeof id==='string'),explanation:rest||undefined});
          i++;continue;
        }
      }
    }
    rows.push({...u});
  }
  return rows;
}
