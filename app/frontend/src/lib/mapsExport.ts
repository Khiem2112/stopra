import type { CoordinateInput } from '../types/trip';

function directionsUrl(points: readonly CoordinateInput[]): string {
  const coordinates = (point: CoordinateInput): string => `${point.lat},${point.lng}`;
  const params = new URLSearchParams({ api: '1', travelmode: 'driving',
    origin: coordinates(points[0]), destination: coordinates(points[points.length-1]) });
  if (points.length > 2) params.set('waypoints', points.slice(1, -1).map(coordinates).join('|'));
  return `https://www.google.com/maps/dir/?${params}`;
}

export function googleMapsChunks(points: readonly CoordinateInput[]): string[] {
  if (points.some((p) => !Number.isFinite(p.lat) || !Number.isFinite(p.lng)
      || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180)) {
    throw new Error('Tọa độ xuất Google Maps không hợp lệ.');
  }
  const urls: string[] = [];
  let first = 0;
  while (first < points.length-1) {
    let last = Math.min(first+4, points.length-1);
    let url = directionsUrl(points.slice(first, last+1));
    while (url.length > 2048 && last > first+1) {
      last -= 1;
      url = directionsUrl(points.slice(first, last+1));
    }
    if (url.length > 2048) throw new Error('Chặng đường quá dài để mở trực tiếp trên Google Maps.');
    urls.push(url);
    first = last;
  }
  return urls;
}
