export type DhanInput = { clientId:string; token:string; depth:string|null; underlying:string|null };
export type DhanStatus = {
  storage:boolean; secure:boolean;
  connection:null|{
    masked:string; depth:string|null; underlying:string|null; expiresAt:string;
    state:"running"|"scheduled"|"stopped"|"error"; message:string;
    lastSample:string|null; lastArchive:string|null; next:string|null; pending:number;
  };
};
export type DhanRecording = {
  id:string; symbol:string; clock:"exchange"|"observed"; kind:"depth"|"iv"; first:string; last:string; samples:number;
};
