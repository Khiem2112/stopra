import type { SamplePromptItem, UnresolvedReason } from '../types/trip';

export const HCMC_CENTER_LNGLAT: [number, number] = [106.7009, 10.7769];

export const SAMPLE_PROMPTS: SamplePromptItem[] = [
  {
    id: 'coffee-landmark',
    title: 'Bến Thành -> Nhà thờ Đức Bà -> Landmark 81',
    prompt: 'Đi từ Chợ Bến Thành, ghé quán cà phê gần Nhà thờ Đức Bà rồi về Landmark 81',
  },
  {
    id: 'gps-errands',
    title: 'Vị trí hiện tại -> Bitexco -> Hồ Con Rùa',
    prompt: 'Đi từ vị trí hiện tại qua Bitexco Financial Tower rồi đến Hồ Con Rùa',
  },
  {
    id: 'roundtrip-center',
    title: 'Dinh Độc Lập -> Bưu điện TP -> Chợ Bến Thành',
    prompt: 'Bắt đầu từ Dinh Độc Lập, ghé Bưu điện Trung tâm Sài Gòn rồi quay lại điểm xuất phát',
  },
];

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) {
    return '0 m';
  }
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0 phút';
  }
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes} phút`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} giờ ${minutes} phút` : `${hours} giờ`;
}

export function formatConfidencePercent(confidence: number | null): string | null {
  if (confidence === null || !Number.isFinite(confidence)) {
    return null;
  }
  return `${Math.round(confidence * 100)}%`;
}

export function formatCoordinates(lat: number, lng: number): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return '';
  }
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

const PLACE_CATEGORY_LABELS: Record<string, string> = {
  cafe: 'Quán cà phê',
  coffee: 'Quán cà phê',
  restaurant: 'Nhà hàng',
  fast_food: 'Đồ ăn nhanh',
  food_court: 'Khu ẩm thực',
  bar: 'Quán bar',
  pub: 'Quán pub',
  hospital: 'Bệnh viện',
  clinic: 'Phòng khám',
  pharmacy: 'Nhà thuốc',
  park: 'Công viên',
  garden: 'Vườn',
  museum: 'Bảo tàng',
  gallery: 'Phòng trưng bày',
  attraction: 'Điểm tham quan',
  monument: 'Di tích',
  hotel: 'Khách sạn',
  hostel: 'Nhà nghỉ',
  school: 'Trường học',
  college: 'Cao đẳng',
  university: 'Đại học',
  fuel: 'Trạm xăng',
  bank: 'Ngân hàng',
  atm: 'ATM',
  supermarket: 'Siêu thị',
  convenience: 'Cửa hàng tiện lợi',
  mall: 'Trung tâm thương mại',
  marketplace: 'Chợ',
  cinema: 'Rạp chiếu phim',
  theatre: 'Nhà hát',
  library: 'Thư viện',
  post_office: 'Bưu điện',
  bus_stop: 'Trạm xe buýt',
  station: 'Nhà ga',
  ferry_terminal: 'Bến phà',
  place_of_worship: 'Cơ sở tôn giáo',
  building: 'Công trình',
  neighbourhood: 'Khu dân cư',
  suburb: 'Phường / Khu vực',
  quarter: 'Khu vực',
};

export function formatPlaceCategoryLabel(category: string | null): string | null {
  if (!category) {
    return null;
  }
  const normalized = category.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized in PLACE_CATEGORY_LABELS) {
    return PLACE_CATEGORY_LABELS[normalized];
  }
  return normalized.replace(/[_-]+/g, ' ');
}

export function formatSourceLabel(source: string | null): string {
  switch (source) {
    case 'gps':
      return 'Vị trí hiện tại';
    case 'map_pin':
      return 'Ghim bản đồ';
    case 'map_feature':
      return 'Bản đồ';
    case 'postgis_direct':
      return 'Địa điểm';
    case 'postgis_street_fallback':
      return 'Tuyến đường';
    case 'postgis_category_nearby':
      return 'Gần địa danh';
    case 'user_candidate':
      return 'Đã chọn';
    default:
      return 'Địa điểm';
  }
}

export function formatUnresolvedReason(reason: UnresolvedReason): string {
  switch (reason) {
    case 'missing_current_location':
      return 'Thiếu GPS hiện tại';
    case 'missing_start_location':
      return 'Thiếu điểm xuất phát';
    case 'category_not_found':
      return 'Không thấy danh mục phù hợp';
    case 'ambiguous':
      return 'Có nhiều địa điểm trùng tên';
    case 'not_found':
    default:
      return 'Chưa tìm thấy chính xác';
  }
}

export function getFriendlyErrorGuidance(code: string | null, fallbackMessage: string): {
  headline: string;
  actionHint: string;
  suggestManualSearch: boolean;
} {
  switch (code) {
    case 'LLM_UNAVAILABLE':
    case 'LLM_CONFIG_ERROR':
      return {
        headline: 'Tính năng hiểu yêu cầu tự nhiên tạm thời gián đoạn.',
        actionHint:
          'Nội dung bạn nhập vẫn được giữ nguyên. Bạn có thể thử lại hoặc tìm và thêm điểm dừng thủ công.',
        suggestManualSearch: true,
      };
    case 'LLM_INVALID_SCHEMA':
      return {
        headline: 'Chưa nhận diện được rõ các điểm dừng trong yêu cầu.',
        actionHint:
          'Hãy viết rõ tên điểm xuất phát và điểm đến hơn, hoặc tìm và thêm điểm dừng thủ công.',
        suggestManualSearch: true,
      };
    case 'RATE_LIMIT_EXCEEDED':
      return {
        headline: 'Bạn đang gửi yêu cầu quá nhanh.',
        actionHint: 'Vui lòng chờ vài giây rồi thử lại. Nội dung bạn đã nhập vẫn được giữ nguyên.',
        suggestManualSearch: false,
      };
    case 'MAX_TRIP_STOPS_EXCEEDED':
      return {
        headline: 'Lộ trình đã đạt giới hạn tối đa 15 điểm dừng.',
        actionHint:
          'Vui lòng mở danh sách chỉnh sửa để bỏ bớt điểm dừng trước khi thêm điểm mới.',
        suggestManualSearch: true,
      };
    case 'LLM_STOP_COUNT_OUT_OF_RANGE':
    case 'INVALID_TRIP_STOPS':
      return {
        headline: 'Số lượng điểm dừng cần nằm trong khoảng từ 2 đến 15 điểm.',
        actionHint: 'Hãy bổ sung hoặc điều chỉnh danh sách điểm dừng và thử lại.',
        suggestManualSearch: true,
      };
    case 'LLM_EMPTY_PROMPT':
      return {
        headline: 'Vui lòng nhập mô tả hành trình hoặc thêm ít nhất 2 điểm dừng.',
        actionHint: 'Bạn có thể chọn nhanh một ví dụ hoặc dùng GPS để bắt đầu.',
        suggestManualSearch: true,
      };
    case 'NETWORK_ERROR':
      return {
        headline: 'Không thể kết nối đến máy chủ lập lộ trình.',
        actionHint: 'Kiểm tra kết nối mạng rồi nhấn Thử lại. Các điểm dừng của bạn vẫn được giữ nguyên.',
        suggestManualSearch: false,
      };
    default:
      return {
        headline: fallbackMessage || 'Không thể lập lộ trình lúc này.',
        actionHint: 'Thử gửi lại yêu cầu hoặc tìm địa điểm thủ công trên bản đồ.',
        suggestManualSearch: true,
      };
  }
}
