import {LIMITS,SPEECH_PROFILE,MASHA_PROFILE,planFragments,renderAzure} from './azure-tts.mjs';

// Only an explicitly authorized Preview profile can enable synthesis.
export function renderGrant(env,id,revision){
  if(env.VERCEL_ENV!=='preview'||![SPEECH_PROFILE,MASHA_PROFILE].includes(env.HIBIKI_RENDER_PROFILE)||
    env.HIBIKI_RENDER_EPISODE_ID!==id||env.HIBIKI_RENDER_REVISION!==String(revision))return null;
  return {...LIMITS,profile:env.HIBIKI_RENDER_PROFILE};
}

export function requireRenderGrant(env,id,revision,profile,authorize=renderGrant){
  const grant=authorize(env,id,revision);
  if(!grant||grant.profile!==profile)throw Error('Rendering disabled: exact Preview render grant unavailable');
  return grant;
}

export function validateRenderPlan(script,grant){
  if(!grant||![SPEECH_PROFILE,MASHA_PROFILE].includes(grant.profile))throw Error('Rendering disabled: owner must approve TTS budget');
  return planFragments(script,grant,grant.profile);
}

export async function renderSpeech(script,env=process.env,request=fetch,grant){
  validateRenderPlan(script,grant);
  return renderAzure(script,env,request,grant);
}
