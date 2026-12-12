/*
 * Real weather for the sky overhead, without ever asking where you are.
 *
 * The only location signal is the IANA time zone the browser already reports
 * (e.g. "America/Winnipeg"). That names a representative city, whose
 * approximate coordinates (rounded to ~1 km) are sent to free, key-less APIs:
 *
 *   - Open-Meteo forecast      current / hourly / daily / 15-minute weather
 *   - Open-Meteo air quality   pollutants, AQI, UV, pollen
 *   - Open-Meteo geocoding     resolves time zones not in the table below
 *   - sunrise-sunset.org       twilights and solar noon
 *   - wttr.in                  a second opinion plus moon phase (optional)
 *
 * Every request is best-effort: the sky keeps its simulated weather until a
 * fetch lands, and a failed source simply leaves its section out.
 */

export interface Place {
  /** representative city for the time zone */
  name: string;
  region?: string;
  country?: string;
  latitude: number;
  longitude: number;
  timezone: string;
  elevation?: number;
  population?: number;
}

export type Num = number | null | undefined;
export type Series = Record<string, (number | string | null)[]>;

export interface WeatherData {
  place: Place;
  fetchedAt: number;
  /** Open-Meteo forecast payload sections, kept whole so the UI can show all of it */
  current: Record<string, Num | string>;
  currentUnits: Record<string, string>;
  hourly: Series;
  hourlyUnits: Record<string, string>;
  daily: Series;
  dailyUnits: Record<string, string>;
  minutely: Series;
  minutelyUnits: Record<string, string>;
  elevation?: number;
  utcOffsetSeconds?: number;
  timezoneAbbreviation?: string;
  /** Open-Meteo air-quality payload sections */
  airCurrent: Record<string, Num | string>;
  airCurrentUnits: Record<string, string>;
  airHourly: Series;
  airHourlyUnits: Record<string, string>;
  /** sunrise-sunset.org results (clock strings in the place's zone) */
  sun?: Record<string, string>;
  /** wttr.in second opinion */
  wttr?: {
    description?: string;
    tempC?: number;
    feelsLikeC?: number;
    humidity?: number;
    visibilityKm?: number;
    uvIndex?: number;
    pressureHpa?: number;
    precipMm?: number;
    cloudCover?: number;
    windKmh?: number;
    windDirDeg?: number;
    moonPhase?: string;
    moonIllumination?: number;
    moonrise?: string;
    moonset?: string;
    chanceOfRain?: number;
    chanceOfSnow?: number;
    chanceOfFog?: number;
    chanceOfThunder?: number;
  };
  sources: string[];
}

/** Everything the renderer and the soundscape need, in scene-friendly units. */
export interface SceneWeather {
  weatherCode: number;
  temperature: number;
  apparentTemperature: number;
  humidity: number; // %
  cloudLow: number; // 0..1
  cloudMid: number;
  cloudHigh: number;
  cloudTotal: number;
  rainMmH: number;
  snowCmH: number;
  precipitationMmH: number;
  windKmh: number;
  windGustKmh: number;
  /** meteorological: the direction the wind comes FROM, degrees */
  windDirDeg: number;
  windMidKmh: number;
  windMidDirDeg: number;
  windHighKmh: number;
  windHighDirDeg: number;
  visibilityM: number;
  fog: number; // 0..1
  haze: number; // 0..1, humidity + aerosol
  thunderstorm: number; // 0..1
  cape: number;
  pressureHpa: number;
  uvIndex: number;
  isDay: boolean;
  sunriseHours: number | null;
  sunsetHours: number | null;
}

export const DEFAULT_SCENE_WEATHER: SceneWeather = {
  weatherCode: 2,
  temperature: 14,
  apparentTemperature: 14,
  humidity: 55,
  cloudLow: 0.42,
  cloudMid: 0.25,
  cloudHigh: 0.35,
  cloudTotal: 0.5,
  rainMmH: 0,
  snowCmH: 0,
  precipitationMmH: 0,
  windKmh: 14,
  windGustKmh: 24,
  windDirDeg: 250,
  windMidKmh: 26,
  windMidDirDeg: 262,
  windHighKmh: 48,
  windHighDirDeg: 275,
  visibilityM: 24000,
  fog: 0,
  haze: 0.25,
  thunderstorm: 0,
  cape: 0,
  pressureHpa: 1015,
  uvIndex: 3,
  isDay: true,
  sunriseHours: null,
  sunsetHours: null,
};

/* ------------------------------------------------------------------ places */

/** Representative city per zone: [name, latitude, longitude, region, country]. */
const ZONES: Record<string, [string, number, number, string, string]> = {
  "Pacific/Auckland": ["Auckland", -36.85, 174.76, "Auckland", "New Zealand"],
  "Pacific/Chatham": ["Chatham Islands", -43.95, -176.5, "Chatham Islands", "New Zealand"],
  "Australia/Sydney": ["Sydney", -33.87, 151.21, "New South Wales", "Australia"],
  "Australia/Melbourne": ["Melbourne", -37.81, 144.96, "Victoria", "Australia"],
  "Australia/Brisbane": ["Brisbane", -27.47, 153.03, "Queensland", "Australia"],
  "Australia/Adelaide": ["Adelaide", -34.93, 138.6, "South Australia", "Australia"],
  "Australia/Perth": ["Perth", -31.95, 115.86, "Western Australia", "Australia"],
  "Australia/Hobart": ["Hobart", -42.88, 147.33, "Tasmania", "Australia"],
  "Australia/Darwin": ["Darwin", -12.46, 130.84, "Northern Territory", "Australia"],
  "Asia/Tokyo": ["Tokyo", 35.68, 139.69, "Tokyo", "Japan"],
  "Asia/Seoul": ["Seoul", 37.57, 126.98, "Seoul", "South Korea"],
  "Asia/Shanghai": ["Shanghai", 31.23, 121.47, "Shanghai", "China"],
  "Asia/Hong_Kong": ["Hong Kong", 22.32, 114.17, "Hong Kong", "Hong Kong"],
  "Asia/Taipei": ["Taipei", 25.03, 121.57, "Taipei", "Taiwan"],
  "Asia/Singapore": ["Singapore", 1.35, 103.82, "Singapore", "Singapore"],
  "Asia/Manila": ["Manila", 14.6, 120.98, "Metro Manila", "Philippines"],
  "Asia/Jakarta": ["Jakarta", -6.21, 106.85, "Jakarta", "Indonesia"],
  "Asia/Makassar": ["Makassar", -5.15, 119.43, "South Sulawesi", "Indonesia"],
  "Asia/Jayapura": ["Jayapura", -2.55, 140.7, "Papua", "Indonesia"],
  "Asia/Bangkok": ["Bangkok", 13.76, 100.5, "Bangkok", "Thailand"],
  "Asia/Ho_Chi_Minh": ["Ho Chi Minh City", 10.82, 106.63, "Ho Chi Minh", "Vietnam"],
  "Asia/Kuala_Lumpur": ["Kuala Lumpur", 3.14, 101.69, "Kuala Lumpur", "Malaysia"],
  "Asia/Yangon": ["Yangon", 16.84, 96.17, "Yangon", "Myanmar"],
  "Asia/Dhaka": ["Dhaka", 23.81, 90.41, "Dhaka", "Bangladesh"],
  "Asia/Kathmandu": ["Kathmandu", 27.71, 85.32, "Bagmati", "Nepal"],
  "Asia/Kolkata": ["Kolkata", 22.57, 88.36, "West Bengal", "India"],
  "Asia/Colombo": ["Colombo", 6.93, 79.86, "Western Province", "Sri Lanka"],
  "Asia/Karachi": ["Karachi", 24.86, 67.0, "Sindh", "Pakistan"],
  "Asia/Kabul": ["Kabul", 34.53, 69.17, "Kabul", "Afghanistan"],
  "Asia/Tehran": ["Tehran", 35.69, 51.42, "Tehran", "Iran"],
  "Asia/Dubai": ["Dubai", 25.2, 55.27, "Dubai", "United Arab Emirates"],
  "Asia/Baku": ["Baku", 40.41, 49.87, "Baku", "Azerbaijan"],
  "Asia/Tbilisi": ["Tbilisi", 41.72, 44.78, "Tbilisi", "Georgia"],
  "Asia/Yerevan": ["Yerevan", 40.19, 44.51, "Yerevan", "Armenia"],
  "Asia/Almaty": ["Almaty", 43.24, 76.89, "Almaty", "Kazakhstan"],
  "Asia/Tashkent": ["Tashkent", 41.3, 69.24, "Tashkent", "Uzbekistan"],
  "Asia/Ulaanbaatar": ["Ulaanbaatar", 47.92, 106.92, "Ulaanbaatar", "Mongolia"],
  "Asia/Vladivostok": ["Vladivostok", 43.12, 131.89, "Primorsky Krai", "Russia"],
  "Asia/Yakutsk": ["Yakutsk", 62.03, 129.73, "Sakha Republic", "Russia"],
  "Asia/Krasnoyarsk": ["Krasnoyarsk", 56.02, 92.85, "Krasnoyarsk Krai", "Russia"],
  "Asia/Novosibirsk": ["Novosibirsk", 55.01, 82.93, "Novosibirsk Oblast", "Russia"],
  "Asia/Omsk": ["Omsk", 54.99, 73.37, "Omsk Oblast", "Russia"],
  "Asia/Yekaterinburg": ["Yekaterinburg", 56.84, 60.65, "Sverdlovsk Oblast", "Russia"],
  "Europe/Moscow": ["Moscow", 55.76, 37.62, "Moscow", "Russia"],
  "Europe/Istanbul": ["Istanbul", 41.01, 28.98, "Istanbul", "Türkiye"],
  "Asia/Jerusalem": ["Jerusalem", 31.77, 35.21, "Jerusalem", "Israel"],
  "Asia/Beirut": ["Beirut", 33.89, 35.5, "Beirut", "Lebanon"],
  "Asia/Nicosia": ["Nicosia", 35.19, 33.38, "Nicosia", "Cyprus"],
  "Europe/Athens": ["Athens", 37.98, 23.73, "Attica", "Greece"],
  "Europe/Bucharest": ["Bucharest", 44.43, 26.1, "Bucharest", "Romania"],
  "Europe/Kyiv": ["Kyiv", 50.45, 30.52, "Kyiv", "Ukraine"],
  "Europe/Kiev": ["Kyiv", 50.45, 30.52, "Kyiv", "Ukraine"],
  "Europe/Helsinki": ["Helsinki", 60.17, 24.94, "Uusimaa", "Finland"],
  "Europe/Riga": ["Riga", 56.95, 24.11, "Riga", "Latvia"],
  "Europe/Vilnius": ["Vilnius", 54.69, 25.28, "Vilnius", "Lithuania"],
  "Europe/Tallinn": ["Tallinn", 59.44, 24.75, "Harju", "Estonia"],
  "Europe/Warsaw": ["Warsaw", 52.23, 21.01, "Mazovia", "Poland"],
  "Europe/Prague": ["Prague", 50.08, 14.42, "Prague", "Czechia"],
  "Europe/Budapest": ["Budapest", 47.5, 19.04, "Budapest", "Hungary"],
  "Europe/Vienna": ["Vienna", 48.21, 16.37, "Vienna", "Austria"],
  "Europe/Berlin": ["Berlin", 52.52, 13.41, "Berlin", "Germany"],
  "Europe/Paris": ["Paris", 48.86, 2.35, "Île-de-France", "France"],
  "Europe/Madrid": ["Madrid", 40.42, -3.7, "Madrid", "Spain"],
  "Europe/Rome": ["Rome", 41.9, 12.5, "Lazio", "Italy"],
  "Europe/Amsterdam": ["Amsterdam", 52.37, 4.9, "North Holland", "Netherlands"],
  "Europe/Brussels": ["Brussels", 50.85, 4.35, "Brussels", "Belgium"],
  "Europe/Zurich": ["Zurich", 47.38, 8.54, "Zurich", "Switzerland"],
  "Europe/Stockholm": ["Stockholm", 59.33, 18.07, "Stockholm", "Sweden"],
  "Europe/Oslo": ["Oslo", 59.91, 10.75, "Oslo", "Norway"],
  "Europe/Copenhagen": ["Copenhagen", 55.68, 12.57, "Capital Region", "Denmark"],
  "Europe/London": ["London", 51.51, -0.13, "England", "United Kingdom"],
  "Europe/Dublin": ["Dublin", 53.35, -6.26, "Leinster", "Ireland"],
  "Europe/Lisbon": ["Lisbon", 38.72, -9.14, "Lisbon", "Portugal"],
  "Atlantic/Reykjavik": ["Reykjavík", 64.15, -21.94, "Capital Region", "Iceland"],
  "Atlantic/Azores": ["Ponta Delgada", 37.74, -25.67, "Azores", "Portugal"],
  "Africa/Cairo": ["Cairo", 30.04, 31.24, "Cairo", "Egypt"],
  "Africa/Lagos": ["Lagos", 6.52, 3.37, "Lagos", "Nigeria"],
  "Africa/Accra": ["Accra", 5.6, -0.19, "Greater Accra", "Ghana"],
  "Africa/Nairobi": ["Nairobi", -1.29, 36.82, "Nairobi", "Kenya"],
  "Africa/Johannesburg": ["Johannesburg", -26.2, 28.05, "Gauteng", "South Africa"],
  "Africa/Casablanca": ["Casablanca", 33.57, -7.59, "Casablanca-Settat", "Morocco"],
  "Africa/Algiers": ["Algiers", 36.75, 3.06, "Algiers", "Algeria"],
  "Africa/Tunis": ["Tunis", 36.81, 10.18, "Tunis", "Tunisia"],
  "America/St_Johns": ["St. John's", 47.56, -52.71, "Newfoundland and Labrador", "Canada"],
  "America/Halifax": ["Halifax", 44.65, -63.57, "Nova Scotia", "Canada"],
  "America/Toronto": ["Toronto", 43.65, -79.38, "Ontario", "Canada"],
  "America/Montreal": ["Montreal", 45.5, -73.57, "Quebec", "Canada"],
  "America/Winnipeg": ["Winnipeg", 49.88, -97.15, "Manitoba", "Canada"],
  "America/Regina": ["Regina", 50.45, -104.62, "Saskatchewan", "Canada"],
  "America/Edmonton": ["Edmonton", 53.55, -113.49, "Alberta", "Canada"],
  "America/Vancouver": ["Vancouver", 49.28, -123.12, "British Columbia", "Canada"],
  "America/Anchorage": ["Anchorage", 61.22, -149.9, "Alaska", "United States"],
  "Pacific/Honolulu": ["Honolulu", 21.31, -157.86, "Hawaii", "United States"],
  "America/New_York": ["New York", 40.71, -74.01, "New York", "United States"],
  "America/Detroit": ["Detroit", 42.33, -83.05, "Michigan", "United States"],
  "America/Chicago": ["Chicago", 41.88, -87.63, "Illinois", "United States"],
  "America/Denver": ["Denver", 39.74, -104.99, "Colorado", "United States"],
  "America/Phoenix": ["Phoenix", 33.45, -112.07, "Arizona", "United States"],
  "America/Los_Angeles": ["Los Angeles", 34.05, -118.24, "California", "United States"],
  "America/Tijuana": ["Tijuana", 32.51, -117.04, "Baja California", "Mexico"],
  "America/Mexico_City": ["Mexico City", 19.43, -99.13, "Mexico City", "Mexico"],
  "America/Bogota": ["Bogotá", 4.71, -74.07, "Bogotá", "Colombia"],
  "America/Lima": ["Lima", -12.05, -77.04, "Lima", "Peru"],
  "America/Santiago": ["Santiago", -33.45, -70.67, "Santiago Metropolitan", "Chile"],
  "America/Argentina/Buenos_Aires": ["Buenos Aires", -34.6, -58.38, "Buenos Aires", "Argentina"],
  "America/Sao_Paulo": ["São Paulo", -23.55, -46.63, "São Paulo", "Brazil"],
  "America/La_Paz": ["La Paz", -16.49, -68.12, "La Paz", "Bolivia"],
  "America/Caracas": ["Caracas", 10.48, -66.9, "Capital District", "Venezuela"],
  "America/Havana": ["Havana", 23.11, -82.37, "Havana", "Cuba"],
  "America/Puerto_Rico": ["San Juan", 18.47, -66.11, "San Juan", "Puerto Rico"],
  "Pacific/Fiji": ["Suva", -18.12, 178.45, "Central", "Fiji"],
  "Pacific/Guam": ["Hagåtña", 13.48, 144.75, "Guam", "Guam"],
  UTC: ["Greenwich", 51.48, 0, "London", "United Kingdom"],
  "Etc/UTC": ["Greenwich", 51.48, 0, "London", "United Kingdom"],
  "Etc/GMT": ["Greenwich", 51.48, 0, "London", "United Kingdom"],
};

export function detectedTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** "America/North_Dakota/Center" -> "Center"; "America/New_York" -> "New York". */
export function timezoneCity(tz: string): string {
  const parts = tz.split("/");
  return (parts[parts.length - 1] || tz).replace(/_/g, " ");
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function placeForTimezone(tz: string): Place | null {
  const hit = ZONES[tz];
  if (hit) {
    return { name: hit[0], latitude: hit[1], longitude: hit[2], region: hit[3], country: hit[4], timezone: tz };
  }
  // Etc/GMT+5 means UTC-5 (the sign is inverted by design in the tz database).
  const etc = /^Etc\/GMT([+-]\d{1,2})$/.exec(tz);
  if (etc) {
    const offset = -Number(etc[1]);
    return {
      name: `UTC${offset >= 0 ? "+" : ""}${offset}`,
      latitude: 20,
      longitude: round2(offset * 15),
      timezone: tz,
    };
  }
  return null;
}

/** Common zones offered in the override picker. */
export const COMMON_TIMEZONES = Object.keys(ZONES).sort();

/* ------------------------------------------------------------------ labels */

export const WEATHER_CODES: Record<number, string> = {
  0: "Clear sky",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime fog",
  51: "Light drizzle",
  53: "Drizzle",
  55: "Dense drizzle",
  56: "Freezing drizzle",
  57: "Dense freezing drizzle",
  61: "Light rain",
  63: "Rain",
  65: "Heavy rain",
  66: "Freezing rain",
  67: "Heavy freezing rain",
  71: "Light snow",
  73: "Snow",
  75: "Heavy snow",
  77: "Snow grains",
  80: "Light showers",
  81: "Showers",
  82: "Violent showers",
  85: "Snow showers",
  86: "Heavy snow showers",
  95: "Thunderstorm",
  96: "Thunderstorm with hail",
  99: "Thunderstorm with heavy hail",
};

export function weatherCodeLabel(code: Num): string {
  if (code == null) return "—";
  return WEATHER_CODES[code] ?? `Weather code ${code}`;
}

export type ConditionKind = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "thunder";

export function conditionKind(code: Num): ConditionKind {
  if (code == null) return "partly";
  if (code === 0 || code === 1) return "clear";
  if (code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95) return "thunder";
  return "rain";
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export function compass(deg: Num): string {
  if (deg == null || !Number.isFinite(deg)) return "—";
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

export const VARIABLE_LABELS: Record<string, string> = {
  temperature_2m: "Temperature",
  relative_humidity_2m: "Humidity",
  dew_point_2m: "Dew point",
  apparent_temperature: "Feels like",
  is_day: "Daylight",
  precipitation: "Precipitation",
  precipitation_probability: "Precipitation chance",
  rain: "Rain",
  showers: "Showers",
  snowfall: "Snowfall",
  snow_depth: "Snow depth",
  weather_code: "Condition",
  cloud_cover: "Cloud cover",
  cloud_cover_low: "Low cloud",
  cloud_cover_mid: "Mid cloud",
  cloud_cover_high: "High cloud",
  pressure_msl: "Pressure (sea level)",
  surface_pressure: "Pressure (surface)",
  wind_speed_10m: "Wind",
  wind_speed_80m: "Wind at 80 m",
  wind_speed_120m: "Wind at 120 m",
  wind_speed_180m: "Wind at 180 m",
  wind_direction_10m: "Wind direction",
  wind_direction_80m: "Wind direction at 80 m",
  wind_direction_120m: "Wind direction at 120 m",
  wind_direction_180m: "Wind direction at 180 m",
  wind_gusts_10m: "Wind gusts",
  visibility: "Visibility",
  cape: "CAPE",
  freezing_level_height: "Freezing level",
  boundary_layer_height: "Boundary layer",
  total_column_integrated_water_vapour: "Column water vapour",
  evapotranspiration: "Evapotranspiration",
  et0_fao_evapotranspiration: "Reference evapotranspiration",
  vapour_pressure_deficit: "Vapour pressure deficit",
  temperature_80m: "Temperature at 80 m",
  temperature_120m: "Temperature at 120 m",
  temperature_180m: "Temperature at 180 m",
  soil_temperature_0cm: "Soil temperature (surface)",
  soil_temperature_6cm: "Soil temperature (6 cm)",
  soil_temperature_18cm: "Soil temperature (18 cm)",
  soil_temperature_54cm: "Soil temperature (54 cm)",
  soil_moisture_0_to_1cm: "Soil moisture (0–1 cm)",
  soil_moisture_1_to_3cm: "Soil moisture (1–3 cm)",
  soil_moisture_3_to_9cm: "Soil moisture (3–9 cm)",
  soil_moisture_9_to_27cm: "Soil moisture (9–27 cm)",
  soil_moisture_27_to_81cm: "Soil moisture (27–81 cm)",
  shortwave_radiation: "Shortwave radiation",
  direct_radiation: "Direct radiation",
  diffuse_radiation: "Diffuse radiation",
  direct_normal_irradiance: "Direct normal irradiance",
  global_tilted_irradiance: "Global tilted irradiance",
  terrestrial_radiation: "Terrestrial radiation",
  shortwave_radiation_instant: "Shortwave radiation (instant)",
  direct_radiation_instant: "Direct radiation (instant)",
  diffuse_radiation_instant: "Diffuse radiation (instant)",
  lightning_potential: "Lightning potential",
  snowfall_height: "Snowfall height",
  sunshine_duration: "Sunshine",
  pm10: "PM10",
  pm2_5: "PM2.5",
  carbon_monoxide: "Carbon monoxide",
  carbon_dioxide: "Carbon dioxide",
  nitrogen_dioxide: "Nitrogen dioxide",
  sulphur_dioxide: "Sulphur dioxide",
  ozone: "Ozone",
  aerosol_optical_depth: "Aerosol optical depth",
  dust: "Dust",
  uv_index: "UV index",
  uv_index_clear_sky: "UV index (clear sky)",
  ammonia: "Ammonia",
  methane: "Methane",
  alder_pollen: "Alder pollen",
  birch_pollen: "Birch pollen",
  grass_pollen: "Grass pollen",
  mugwort_pollen: "Mugwort pollen",
  olive_pollen: "Olive pollen",
  ragweed_pollen: "Ragweed pollen",
  european_aqi: "European AQI",
  european_aqi_pm2_5: "European AQI (PM2.5)",
  european_aqi_pm10: "European AQI (PM10)",
  european_aqi_no2: "European AQI (NO₂)",
  european_aqi_o3: "European AQI (O₃)",
  european_aqi_so2: "European AQI (SO₂)",
  us_aqi: "US AQI",
  us_aqi_pm2_5: "US AQI (PM2.5)",
  us_aqi_pm10: "US AQI (PM10)",
  us_aqi_no2: "US AQI (NO₂)",
  us_aqi_co: "US AQI (CO)",
  us_aqi_o3: "US AQI (O₃)",
  us_aqi_so2: "US AQI (SO₂)",
};

export function variableLabel(key: string): string {
  return VARIABLE_LABELS[key] ?? key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/* ------------------------------------------------------------------ fetching */

const CURRENT_VARS =
  "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,snowfall,weather_code,cloud_cover,pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m";
const HOURLY_VARS = [
  "temperature_2m", "relative_humidity_2m", "dew_point_2m", "apparent_temperature",
  "precipitation_probability", "precipitation", "rain", "showers", "snowfall", "snow_depth",
  "weather_code", "pressure_msl", "surface_pressure", "cloud_cover", "cloud_cover_low",
  "cloud_cover_mid", "cloud_cover_high", "visibility", "evapotranspiration",
  "et0_fao_evapotranspiration", "vapour_pressure_deficit", "wind_speed_10m", "wind_speed_80m",
  "wind_speed_120m", "wind_speed_180m", "wind_direction_10m", "wind_direction_80m",
  "wind_direction_120m", "wind_direction_180m", "wind_gusts_10m", "temperature_80m",
  "temperature_120m", "temperature_180m", "soil_temperature_0cm", "soil_temperature_6cm",
  "soil_temperature_18cm", "soil_temperature_54cm", "soil_moisture_0_to_1cm",
  "soil_moisture_1_to_3cm", "soil_moisture_3_to_9cm", "soil_moisture_9_to_27cm",
  "soil_moisture_27_to_81cm", "cape", "freezing_level_height", "boundary_layer_height",
  "total_column_integrated_water_vapour", "shortwave_radiation", "direct_radiation",
  "diffuse_radiation", "direct_normal_irradiance", "global_tilted_irradiance",
  "terrestrial_radiation", "is_day", "sunshine_duration",
].join(",");
const DAILY_VARS = [
  "weather_code", "temperature_2m_max", "temperature_2m_min", "apparent_temperature_max",
  "apparent_temperature_min", "sunrise", "sunset", "daylight_duration", "sunshine_duration",
  "uv_index_max", "uv_index_clear_sky_max", "precipitation_sum", "rain_sum", "showers_sum",
  "snowfall_sum", "precipitation_hours", "precipitation_probability_max", "wind_speed_10m_max",
  "wind_gusts_10m_max", "wind_direction_10m_dominant", "shortwave_radiation_sum",
  "et0_fao_evapotranspiration",
].join(",");
const MINUTELY_VARS =
  "temperature_2m,relative_humidity_2m,dew_point_2m,apparent_temperature,precipitation,rain,snowfall,snowfall_height,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility,cape,lightning_potential,is_day,sunshine_duration";
const AIR_VARS = [
  "pm10", "pm2_5", "carbon_monoxide", "carbon_dioxide", "nitrogen_dioxide", "sulphur_dioxide",
  "ozone", "aerosol_optical_depth", "dust", "uv_index", "uv_index_clear_sky", "ammonia",
  "methane", "alder_pollen", "birch_pollen", "grass_pollen", "mugwort_pollen", "olive_pollen",
  "ragweed_pollen", "european_aqi", "european_aqi_pm2_5", "european_aqi_pm10",
  "european_aqi_no2", "european_aqi_o3", "european_aqi_so2", "us_aqi", "us_aqi_pm2_5",
  "us_aqi_pm10", "us_aqi_no2", "us_aqi_co", "us_aqi_o3", "us_aqi_so2",
].join(",");

async function fetchJson(url: string, timeoutMs = 12000): Promise<any> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return await res.json();
  } finally {
    window.clearTimeout(timer);
  }
}

/** Resolve a zone the table does not know, via Open-Meteo's free geocoder. */
export async function resolvePlace(tz: string): Promise<Place> {
  const known = placeForTimezone(tz);
  if (known) return known;
  const city = timezoneCity(tz);
  try {
    const data = await fetchJson(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=10&language=en&format=json`,
    );
    const results: any[] = Array.isArray(data?.results) ? data.results : [];
    const match =
      results.find((r) => r.timezone === tz) ??
      results.slice().sort((a, b) => (b.population ?? 0) - (a.population ?? 0))[0];
    if (match) {
      return {
        name: match.name ?? city,
        region: match.admin1,
        country: match.country,
        latitude: round2(match.latitude),
        longitude: round2(match.longitude),
        timezone: tz,
        elevation: match.elevation,
        population: match.population,
      };
    }
  } catch {
    /* fall through to the offset estimate */
  }
  // Last resort: longitude from the zone's current UTC offset, mid-latitude.
  let offsetH = 0;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts();
    const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    const m = /GMT([+-]\d{1,2})(?::(\d{2}))?/.exec(name);
    if (m) offsetH = Number(m[1]) + (Number(m[2] ?? 0) / 60) * Math.sign(Number(m[1]) || 1);
  } catch {
    /* keep 0 */
  }
  return { name: city, latitude: 35, longitude: round2(offsetH * 15), timezone: tz };
}

export async function fetchWeather(place: Place): Promise<WeatherData> {
  const lat = round2(place.latitude);
  const lon = round2(place.longitude);
  const tz = encodeURIComponent(place.timezone);
  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=${tz}` +
    `&current=${CURRENT_VARS}&hourly=${HOURLY_VARS}&daily=${DAILY_VARS}&minutely_15=${MINUTELY_VARS}` +
    `&forecast_days=7&past_days=1`;
  const airUrl =
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&timezone=${tz}` +
    `&current=${AIR_VARS}&hourly=${AIR_VARS}&forecast_days=3`;
  const sunUrl = `https://api.sunrise-sunset.org/json?lat=${lat}&lng=${lon}&date=today&tzid=${tz}`;
  const wttrUrl = `https://wttr.in/${lat},${lon}?format=j1`;

  const [forecast, air, sun, wttr] = await Promise.allSettled([
    fetchJson(forecastUrl),
    fetchJson(airUrl),
    fetchJson(sunUrl, 8000),
    fetchJson(wttrUrl, 9000),
  ]);
  if (forecast.status !== "fulfilled") throw new Error("weather forecast unavailable");
  const f = forecast.value;
  const sources = ["Open-Meteo forecast"];
  const data: WeatherData = {
    place: { ...place, latitude: lat, longitude: lon },
    fetchedAt: Date.now(),
    current: f.current ?? {},
    currentUnits: f.current_units ?? {},
    hourly: f.hourly ?? {},
    hourlyUnits: f.hourly_units ?? {},
    daily: f.daily ?? {},
    dailyUnits: f.daily_units ?? {},
    minutely: f.minutely_15 ?? {},
    minutelyUnits: f.minutely_15_units ?? {},
    elevation: typeof f.elevation === "number" ? f.elevation : place.elevation,
    utcOffsetSeconds: f.utc_offset_seconds,
    timezoneAbbreviation: f.timezone_abbreviation,
    airCurrent: {},
    airCurrentUnits: {},
    airHourly: {},
    airHourlyUnits: {},
    sources,
  };
  if (air.status === "fulfilled") {
    data.airCurrent = air.value.current ?? {};
    data.airCurrentUnits = air.value.current_units ?? {};
    data.airHourly = air.value.hourly ?? {};
    data.airHourlyUnits = air.value.hourly_units ?? {};
    sources.push("Open-Meteo air quality");
  }
  if (sun.status === "fulfilled" && sun.value?.results) {
    data.sun = sun.value.results;
    sources.push("sunrise-sunset.org");
  }
  if (wttr.status === "fulfilled") {
    const w = wttr.value;
    const cur = w?.current_condition?.[0];
    const astro = w?.weather?.[0]?.astronomy?.[0];
    const hour = w?.weather?.[0]?.hourly?.[Math.min(7, Math.floor(new Date().getHours() / 3))];
    const num = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    if (cur) {
      data.wttr = {
        description: cur.weatherDesc?.[0]?.value,
        tempC: num(cur.temp_C),
        feelsLikeC: num(cur.FeelsLikeC),
        humidity: num(cur.humidity),
        visibilityKm: num(cur.visibility),
        uvIndex: num(cur.uvIndex),
        pressureHpa: num(cur.pressure),
        precipMm: num(cur.precipMM),
        cloudCover: num(cur.cloudcover),
        windKmh: num(cur.windspeedKmph),
        windDirDeg: num(cur.winddirDegree),
        moonPhase: astro?.moon_phase,
        moonIllumination: num(astro?.moon_illumination),
        moonrise: astro?.moonrise,
        moonset: astro?.moonset,
        chanceOfRain: num(hour?.chanceofrain),
        chanceOfSnow: num(hour?.chanceofsnow),
        chanceOfFog: num(hour?.chanceoffog),
        chanceOfThunder: num(hour?.chanceofthunder),
      };
      sources.push("wttr.in");
    }
  }
  return data;
}

/* ------------------------------------------------------------------ deriving */

const num = (v: Num | string | undefined, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Index of the hourly slot nearest to "now" in the place's local time. */
export function currentHourIndex(data: WeatherData): number {
  const times = (data.hourly.time ?? []) as string[];
  const cur = typeof data.current.time === "string" ? data.current.time : "";
  if (!times.length) return 0;
  let best = 0;
  let bestDiff = Infinity;
  const curMs = Date.parse(cur);
  for (let i = 0; i < times.length; i++) {
    const diff = Math.abs(Date.parse(times[i]) - curMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}

function hourlyAt(data: WeatherData, key: string, idx: number): number | null {
  const v = data.hourly[key]?.[idx];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** "2026-12-12T09:17" or "9:17:30 AM" -> hours of day, or null. */
export function parseClockHours(v: string | null | undefined): number | null {
  if (!v) return null;
  const iso = /T(\d{1,2}):(\d{2})/.exec(v);
  if (iso) return Number(iso[1]) + Number(iso[2]) / 60;
  const ampm = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)/i.exec(v);
  if (ampm) {
    let h = Number(ampm[1]) % 12;
    if (/PM/i.test(ampm[4])) h += 12;
    return h + Number(ampm[2]) / 60;
  }
  return null;
}

/** Minimum scene precipitation implied by a WMO code, so coded rain is visible. */
function codeRates(code: number): { rain: number; snow: number } {
  switch (code) {
    case 51: return { rain: 0.15, snow: 0 };
    case 53: return { rain: 0.4, snow: 0 };
    case 55: case 56: case 57: return { rain: 0.8, snow: 0 };
    case 61: case 80: return { rain: 0.7, snow: 0 };
    case 63: case 66: case 81: return { rain: 2.2, snow: 0 };
    case 65: case 67: case 82: return { rain: 6, snow: 0 };
    case 71: case 85: return { rain: 0, snow: 0.4 };
    case 73: case 77: return { rain: 0, snow: 1.1 };
    case 75: case 86: return { rain: 0, snow: 2.6 };
    case 95: return { rain: 4, snow: 0 };
    case 96: case 99: return { rain: 7, snow: 0 };
    default: return { rain: 0, snow: 0 };
  }
}

export function deriveScene(data: WeatherData): SceneWeather {
  const c = data.current;
  const i = currentHourIndex(data);
  const code = num(c.weather_code, 2);
  const total = clamp01(num(c.cloud_cover, 50) / 100);
  const low = hourlyAt(data, "cloud_cover_low", i);
  const mid = hourlyAt(data, "cloud_cover_mid", i);
  const high = hourlyAt(data, "cloud_cover_high", i);
  const visibility = hourlyAt(data, "visibility", i) ?? (data.wttr?.visibilityKm != null ? data.wttr.visibilityKm * 1000 : 24000);
  const humidity = num(c.relative_humidity_2m, 55);
  const rates = codeRates(code);
  const rain = Math.max(num(c.rain) + num(c.showers), rates.rain);
  const snow = Math.max(num(c.snowfall), rates.snow);
  const wind = num(c.wind_speed_10m, 12);
  const windDir = num(c.wind_direction_10m, 250);
  const windMid = hourlyAt(data, "wind_speed_120m", i) ?? hourlyAt(data, "wind_speed_80m", i) ?? wind * 1.7;
  const windMidDir = hourlyAt(data, "wind_direction_120m", i) ?? hourlyAt(data, "wind_direction_80m", i) ?? windDir + 12;
  const windHigh = hourlyAt(data, "wind_speed_180m", i) ?? windMid * 1.8;
  const windHighDir = hourlyAt(data, "wind_direction_180m", i) ?? windMidDir + 14;
  const cape = hourlyAt(data, "cape", i) ?? 0;
  const aod = num(data.airCurrent.aerosol_optical_depth, 0.08);
  const dailyIdx = Math.max(0, ((data.daily.time ?? []) as string[]).findIndex(
    (d) => typeof c.time === "string" && c.time.startsWith(d),
  ));
  const sunrise = parseClockHours((data.daily.sunrise?.[dailyIdx] as string) ?? data.sun?.sunrise);
  const sunset = parseClockHours((data.daily.sunset?.[dailyIdx] as string) ?? data.sun?.sunset);

  let fog = clamp01(1 - visibility / 6000);
  if (code === 45 || code === 48) fog = Math.max(fog, 0.85);
  if (humidity > 92 && visibility < 4000) fog = Math.max(fog, 0.55);

  return {
    weatherCode: code,
    temperature: num(c.temperature_2m, 14),
    apparentTemperature: num(c.apparent_temperature, num(c.temperature_2m, 14)),
    humidity,
    cloudLow: clamp01(low != null ? low / 100 : total * 0.8),
    cloudMid: clamp01(mid != null ? mid / 100 : total * 0.55),
    cloudHigh: clamp01(high != null ? high / 100 : total * 0.4),
    cloudTotal: total,
    rainMmH: rain,
    snowCmH: snow,
    precipitationMmH: Math.max(num(c.precipitation), rain + snow),
    windKmh: wind,
    windGustKmh: num(c.wind_gusts_10m, wind * 1.5),
    windDirDeg: windDir,
    windMidKmh: windMid,
    windMidDirDeg: windMidDir,
    windHighKmh: windHigh,
    windHighDirDeg: windHighDir,
    visibilityM: visibility,
    fog,
    haze: clamp01(humidity / 160 + aod * 1.6 + fog * 0.4),
    thunderstorm: code >= 95 ? 1 : cape > 1200 && rain > 0.5 ? 0.55 : cape > 2500 ? 0.3 : 0,
    cape,
    pressureHpa: num(c.pressure_msl, 1015),
    uvIndex: num(data.airCurrent.uv_index, 0),
    isDay: num(c.is_day, 1) > 0,
    sunriseHours: sunrise,
    sunsetHours: sunset,
  };
}

/* ------------------------------------------------------------------ override */

export interface WeatherOverride {
  preset: string;
  cloudLow: number;
  cloudMid: number;
  cloudHigh: number;
  rainMmH: number;
  snowCmH: number;
  windKmh: number;
  windDirDeg: number;
  fog: number;
  thunderstorm: number;
  temperature: number;
}

export const OVERRIDE_PRESETS: Record<string, WeatherOverride> = {
  Clear: { preset: "Clear", cloudLow: 0.03, cloudMid: 0.05, cloudHigh: 0.12, rainMmH: 0, snowCmH: 0, windKmh: 9, windDirDeg: 250, fog: 0, thunderstorm: 0, temperature: 19 },
  "Partly cloudy": { preset: "Partly cloudy", cloudLow: 0.42, cloudMid: 0.3, cloudHigh: 0.35, rainMmH: 0, snowCmH: 0, windKmh: 16, windDirDeg: 240, fog: 0, thunderstorm: 0, temperature: 16 },
  Overcast: { preset: "Overcast", cloudLow: 0.94, cloudMid: 0.88, cloudHigh: 0.7, rainMmH: 0, snowCmH: 0, windKmh: 18, windDirDeg: 270, fog: 0.12, thunderstorm: 0, temperature: 10 },
  Fog: { preset: "Fog", cloudLow: 0.85, cloudMid: 0.4, cloudHigh: 0.15, rainMmH: 0, snowCmH: 0, windKmh: 4, windDirDeg: 120, fog: 0.95, thunderstorm: 0, temperature: 6 },
  Rain: { preset: "Rain", cloudLow: 0.92, cloudMid: 0.85, cloudHigh: 0.6, rainMmH: 3.2, snowCmH: 0, windKmh: 26, windDirDeg: 210, fog: 0.22, thunderstorm: 0, temperature: 11 },
  Storm: { preset: "Storm", cloudLow: 0.97, cloudMid: 0.92, cloudHigh: 0.75, rainMmH: 9, snowCmH: 0, windKmh: 62, windDirDeg: 235, fog: 0.3, thunderstorm: 0.25, temperature: 13 },
  Snow: { preset: "Snow", cloudLow: 0.9, cloudMid: 0.8, cloudHigh: 0.55, rainMmH: 0, snowCmH: 1.8, windKmh: 21, windDirDeg: 330, fog: 0.35, thunderstorm: 0, temperature: -4 },
  Thunderstorm: { preset: "Thunderstorm", cloudLow: 0.95, cloudMid: 0.9, cloudHigh: 0.8, rainMmH: 7, snowCmH: 0, windKmh: 44, windDirDeg: 225, fog: 0.18, thunderstorm: 1, temperature: 23 },
};

export function applyOverride(base: SceneWeather, o: WeatherOverride): SceneWeather {
  return {
    ...base,
    weatherCode: o.thunderstorm > 0.6 ? 95 : o.snowCmH > 0.1 ? 73 : o.rainMmH > 0.1 ? 63 : o.fog > 0.6 ? 45 : o.cloudLow > 0.85 ? 3 : o.cloudLow > 0.25 ? 2 : 1,
    temperature: o.temperature,
    apparentTemperature: o.temperature - Math.max(0, o.windKmh - 10) * 0.12,
    cloudLow: clamp01(o.cloudLow),
    cloudMid: clamp01(o.cloudMid),
    cloudHigh: clamp01(o.cloudHigh),
    cloudTotal: clamp01(1 - (1 - o.cloudLow) * (1 - o.cloudMid) * (1 - o.cloudHigh)),
    rainMmH: o.rainMmH,
    snowCmH: o.snowCmH,
    precipitationMmH: o.rainMmH + o.snowCmH,
    windKmh: o.windKmh,
    windGustKmh: o.windKmh * 1.55,
    windDirDeg: o.windDirDeg,
    windMidKmh: o.windKmh * 1.8 + 6,
    windMidDirDeg: o.windDirDeg + 14,
    windHighKmh: o.windKmh * 3 + 14,
    windHighDirDeg: o.windDirDeg + 28,
    visibilityM: o.fog > 0.02 ? Math.max(120, 9000 * (1 - o.fog) ** 2) : 26000,
    fog: clamp01(o.fog),
    haze: clamp01(0.2 + o.fog * 0.6 + o.rainMmH * 0.03),
    thunderstorm: clamp01(o.thunderstorm),
    cape: o.thunderstorm > 0 ? 1800 * o.thunderstorm : base.cape,
  };
}
