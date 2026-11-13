import { describe, expect, it } from 'vitest';
import { googleMapsChunks } from './mapsExport';

describe('Google Maps ordered chunk export', () => {
  it('retains all stops in order with overlapping endpoints and mobile waypoint limits', () => {
    const points = Array.from({ length: 15 }, (_, index) => ({ lat: 10.7+index/1000, lng: 106.7 }));
    const urls = googleMapsChunks(points);
    const recovered: string[] = [];
    urls.forEach((url, index) => {
      expect(url.length).toBeLessThanOrEqual(2048);
      const params = new URL(url).searchParams;
      expect(params.get('api')).toBe('1'); expect(params.get('travelmode')).toBe('driving');
      const waypoints = params.get('waypoints')?.split('|') ?? [];
      expect(waypoints.length).toBeLessThanOrEqual(3);
      const chunk = [params.get('origin') ?? '', ...waypoints, params.get('destination') ?? ''];
      if (index) expect(chunk[0]).toBe(recovered.at(-1));
      recovered.push(...(index ? chunk.slice(1) : chunk));
    });
    expect(recovered).toEqual(points.map((point) => `${point.lat},${point.lng}`));
    expect(urls[0]).toContain('%2C'); expect(urls[0]).toContain('%7C');
  });
  it('supports roundtrips without dropping the repeated endpoint', () => {
    const first = { lat: 10.77, lng: 106.7 };
    const url = new URL(googleMapsChunks([first, { lat: 10.78, lng: 106.71 }, first])[0]);
    expect(url.searchParams.get('origin')).toBe(url.searchParams.get('destination'));
    expect(url.searchParams.get('waypoints')).toBe('10.78,106.71');
  });
  it('rejects invalid points and emits no misleading route for a single point', () => {
    expect(googleMapsChunks([{ lat: 0, lng: 0 }])).toEqual([]);
    expect(() => googleMapsChunks([{ lat: Number.NaN, lng: 1 }, { lat: 1, lng: 2 }])).toThrow();
  });
});
