// Sample v1 telemetry lines and their expected CRCs.
export const telemetryLines = [
  '{"v":1,"seq":1042,"up":521337,"alarm":"warning","reason":"movement","door":"closed","radar":"live","t":[[1,-420,1875,-12],[3,960,2640,8]]}*591A',
  '{"v":1,"seq":1043,"up":521837,"alarm":"normal","reason":"clear","door":"closed","radar":"live","t":[]}*EF72',
  '{"v":1,"seq":1044,"up":522337,"alarm":"unknown","reason":"radar_stale","door":"closed","radar":"stale"}*2FB8',
  '{"v":1,"seq":1045,"up":522410,"alarm":"critical","reason":"door_open","door":"open","radar":"stale"}*1F41',
] as const;
