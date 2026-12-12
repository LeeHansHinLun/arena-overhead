/* Sun and moon positions from the local clock. Scene axes: x = east, y = up, z = south. */

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const OBLIQUITY = 23.44 * DEG;
const SYNODIC_MONTH = 29.530588853;
const NEW_MOON_EPOCH_DAYS = 10962.76; // 2000-01-06 18:14 UTC, in days since the Unix epoch

export type Vec3 = [number, number, number];

export interface Astro {
  sun: Vec3;
  moon: Vec3;
  /** 0 = new, 0.5 = full */
  phase: number;
  /** lit fraction of the lunar disc */
  illum: number;
}

/**
 * No location permission is requested. The hemisphere is inferred from which half of the
 * year the time zone observes daylight saving in; zones without it are assumed subtropical.
 */
export function guessLatitude(): number {
  const y = new Date().getFullYear();
  const jan = new Date(y, 0, 1).getTimezoneOffset();
  const jul = new Date(y, 6, 1).getTimezoneOffset();
  if (jan === jul) return 27;
  return jul < jan ? 44 : -36;
}

function dstHours(d: Date) {
  const y = d.getFullYear();
  const std = Math.max(new Date(y, 0, 1).getTimezoneOffset(), new Date(y, 6, 1).getTimezoneOffset());
  return (std - d.getTimezoneOffset()) / 60;
}

export function clockHours(d: Date) {
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 + d.getMilliseconds() / 3.6e6;
}

function dayOfYear(d: Date) {
  return (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 0)) / 864e5;
}

function horizontal(hourAngle: number, decl: number, lat: number): Vec3 {
  const east = -Math.cos(decl) * Math.sin(hourAngle);
  const up = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  const north = Math.cos(lat) * Math.sin(decl) - Math.sin(lat) * Math.cos(decl) * Math.cos(hourAngle);
  return [east, up, -north];
}

export interface AstroOptions {
  /** hours to add to standard clock time to get local solar time (longitude vs zone meridian) */
  solarCorrectionHours?: number;
  /** daylight-saving hours in force at the place; defaults to the device zone's */
  dstHours?: number;
}

export function computeAstro(date: Date, latDeg: number, opts: AstroOptions = {}): Astro {
  const lat = latDeg * DEG;
  const solar = clockHours(date) - (opts.dstHours ?? dstHours(date)) + (opts.solarCorrectionHours ?? 0);
  const H = (solar - 12) * 15 * DEG;

  const sunLon = (TAU * (dayOfYear(date) - 80)) / 365.24;
  const sunDecl = Math.asin(Math.sin(OBLIQUITY) * Math.sin(sunLon));

  const age = (date.getTime() / 864e5 - NEW_MOON_EPOCH_DAYS) / SYNODIC_MONTH;
  const phase = age - Math.floor(age);
  const elongation = phase * TAU;
  const moonDecl = Math.asin(Math.sin(OBLIQUITY) * Math.sin(sunLon + elongation));

  return {
    sun: horizontal(H, sunDecl, lat),
    moon: horizontal(H - elongation, moonDecl, lat),
    phase,
    illum: (1 - Math.cos(elongation)) / 2,
  };
}

/** Sunrise and sunset as clock hours for the given day. */
export function sunTimes(date: Date, latDeg: number, opts: AstroOptions = {}): { rise: number; set: number } {
  const lat = latDeg * DEG;
  const sunLon = (TAU * (dayOfYear(date) - 80)) / 365.24;
  const decl = Math.asin(Math.sin(OBLIQUITY) * Math.sin(sunLon));
  const c =
    (Math.sin(-0.833 * DEG) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl));
  const h0 = (Math.acos(Math.min(1, Math.max(-1, c))) * 12) / Math.PI;
  const noon = 12 + (opts.dstHours ?? dstHours(date)) - (opts.solarCorrectionHours ?? 0);
  return { rise: noon - h0, set: noon + h0 };
}
