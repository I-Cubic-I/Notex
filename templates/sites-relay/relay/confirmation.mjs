export const CONFIRMATION_TAG='<!-- notex:confirm -->';

// Explicit public metadata from the connected conversation. Literal examples
// in code/quotes or a tag in the middle stay ordinary text. No language guessing.
export function parseConfirmation(text) {
  if(typeof text!=='string')return {text,confirmationRequested:false};
  const suffix=text.match(/(?:^|\r\n|\r|\n)<!-- notex:confirm -->[ \t]*(?:(?:\r\n|\r|\n)[ \t]*)*$/);
  if(!suffix)return {text,confirmationRequested:false};
  const body=text.slice(0,suffix.index);
  let fence;
  for(const line of body.split(/\r\n|\r|\n/)){
    const marker=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(!marker)continue;
    if(fence){
      if(marker[1][0]===fence.char&&marker[1].length>=fence.length&&!marker[2].trim())fence=undefined;
    }else fence={char:marker[1][0],length:marker[1].length};
  }
  if(fence)return {text,confirmationRequested:false};
  return {text:body.trimEnd(),confirmationRequested:Boolean(body.trim())};
}
