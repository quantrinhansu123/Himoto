/** Same audit text for the web renewal dialog and native composer. */
export function buildRenewalNote(note:string,extraAmount:number,extraName:string,outsideAmount:number,outsideName:string){
  const money=(value:number)=>Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g,'.')+' đ';
  const extra=extraAmount>0?`${extraName.trim()} ${money(extraAmount)}`:'',outside=outsideAmount>0?`${outsideName.trim()} ${money(outsideAmount)} (thu ngoài, không cộng tiền hợp đồng)`:'';
  return[note.trim(),extra?`Phí khác: ${extra}`:'',outside?`Phí thu thêm: ${outside}`:''].filter(Boolean).join('\n');
}

/** Older renewal forms saved the VAT included in the total in this audit line. */
export function renewalVatFromNote(note:unknown,total:number){
  const values=typeof note==='string'?[...note.matchAll(/^Phí khác: (?:(?:Phí|Thuế) )?VAT (\d{1,3}(?:\.\d{3})*|\d+) đ\r?$/gimu)]:[];
  const amount=Number(values.at(-1)?.[1].replaceAll('.',''));
  return Number.isSafeInteger(amount)&&amount>0&&amount<=total?amount:0;
}
