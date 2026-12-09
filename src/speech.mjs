import {LIMITS,SPEECH_PROFILE,planFragments,renderAzure} from './azure-tts.mjs';

// An explicit new profile is required: old voice auditions and old Svetlana
// grants cannot accidentally authorize the consolidated renderer.
export function renderGrant(env,id,revision){
  if(env.VERCEL_ENV!=='preview'||env.HIBIKI_RENDER_PROFILE!==SPEECH_PROFILE||
    env.HIBIKI_RENDER_EPISODE_ID!==id||env.HIBIKI_RENDER_REVISION!==String(revision))return null;
  return {...LIMITS,profile:SPEECH_PROFILE};
}

export function validateRenderPlan(script,grant){
  if(!grant||grant.profile!==SPEECH_PROFILE)throw Error('Rendering disabled: owner must approve TTS budget');
  return planFragments(script,grant);
}

export async function renderSpeech(script,env=process.env,request=fetch,grant){
  validateRenderPlan(script,grant);
  return renderAzure(script,env,request,grant);
}
