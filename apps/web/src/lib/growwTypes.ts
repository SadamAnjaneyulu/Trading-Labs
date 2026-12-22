export type GrowwInput = { apiKey:string; secret:string; depth:string|null; underlying:string|null };
export type GrowwStatus = {
  storage:boolean; secure:boolean;
  connection:null|{
    masked:string; depth:string|null; underlying:string|null; loginUntil:string|null;
    state:"running"|"scheduled"|"stopped"|"error"; message:string;
    lastSample:string|null; lastArchive:string|null; next:string|null; pending:number;
  };
};
export type GrowwRecording = {
  id:string; symbol:string; clock:"exchange"|"observed"; kind:"depth"|"iv"; first:string; last:string; samples:number;
};
