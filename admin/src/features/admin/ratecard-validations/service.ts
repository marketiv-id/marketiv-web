import { callAdminApi } from "@/lib/api/call-api";

export type DeliverableDecision = "valid" | "invalid";
export interface RateCardValidationItem { id:string; orderId:string; version:number; source:string; evidenceUrl:string; notes?:string; submittedAt:string; creatorId:string; umkmId:string; projectTitle:string; }
export async function getRateCardValidationQueue(): Promise<RateCardValidationItem[]> { const body=await callAdminApi("getAdminRatecardDeliverableQueue",{},isQueue,"Gagal memuat antrean validasi Rate Card."); return body.items; }
// POST /api/admin/ratecard-deliverables/[deliverableId]/review (RPC review_ratecard_deliverable, 0024).
export async function reviewRateCardDeliverable(deliverableId:string, decision:DeliverableDecision, notes:string) { return callAdminApi("reviewRatecardDeliverable",{deliverableId,decision,notes},isReview,"Gagal menyimpan keputusan validasi."); }
function isQueue(v:unknown):v is {items:RateCardValidationItem[];total:number}{return !!v&&typeof v==="object"&&Array.isArray((v as {items?:unknown}).items);}
function isReview(v:unknown):v is {success:true;deliverableId:string;decision:DeliverableDecision;reviewedAt:string}{const x=v as Record<string,unknown>;return !!x&&x.success===true&&typeof x.deliverableId==="string"&&(x.decision==="valid"||x.decision==="invalid");}

// M-007: escrow held yang deliverable terbarunya divalidasi invalid → refund ke UMKM (RPC 0031).
export interface StuckEscrowItem { orderId:string; escrowId:string; amount:number; umkmId:string; creatorId:string; orderStatus:string; deliverableId:string; deliverableVersion:number; deliverableStatus:string; validationNotes:string|null; validatedAt:string; }
export async function getStuckEscrowQueue(): Promise<StuckEscrowItem[]> { const body=await callAdminApi("getAdminEscrowRefundQueue",{},isStuckQueue,"Gagal memuat escrow tertahan."); return body.items; }
export async function refundStuckEscrow(orderId:string, reason:string) { return callAdminApi("refundStuckEscrow",{orderId,reason},isRefund,"Gagal mengembalikan escrow."); }
function isStuckQueue(v:unknown):v is {items:StuckEscrowItem[];total:number}{return !!v&&typeof v==="object"&&Array.isArray((v as {items?:unknown}).items);}
function isRefund(v:unknown):v is {status:"refunded"|"already_refunded";orderId:string;escrowId:string;amount?:number}{const x=v as Record<string,unknown>;return !!x&&(x.status==="refunded"||x.status==="already_refunded")&&typeof x.orderId==="string";}
