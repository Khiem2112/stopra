BEGIN;

-- Address rows are normalized test inputs. The fixture is used only on the CI database.
WITH fixture(source_id, name, category, house_number, street, ward, district, lng, lat, tag) AS (
    VALUES
        ('ben-thanh', 'Chợ Bến Thành', 'market', NULL, 'Công trường Quách Thị Trang', NULL, 'Quận 1',
            106.698018, 10.772566, 'market'),
        ('notre-dame', 'Nhà thờ Đức Bà', 'landmark', NULL, NULL, NULL, 'Quận 1',
            106.699151, 10.779237, 'landmark'),
        ('nguyen-hue', '120 Nguyễn Huệ', 'address', '120', 'Nguyễn Huệ', NULL, 'Quận 1',
            106.7035, 10.7745, 'address'),
        ('landmark-81', 'Landmark 81 SkyView', 'landmark', NULL, NULL, NULL, 'Bình Thạnh',
            106.721688, 10.795058, 'landmark'),
        ('hang-xanh', 'Ngã tư Hàng Xanh', 'street', NULL, NULL, NULL, 'Bình Thạnh',
            106.711326, 10.801443, 'street'),
        ('ta-hien', '79 Tạ Hiện', 'address', '79', 'Tạ Hiện', 'Cát Lái', 'Thủ Đức',
            106.7648, 10.7785, 'address'),
        ('vo-van-tan', '45 Võ Văn Tần', 'address', '45', 'Võ Văn Tần', NULL, 'Quận 3',
            106.6946, 10.7800, 'address'),
        ('suoi-tien', 'Suối Tiên', 'landmark', NULL, NULL, NULL, 'Thủ Đức',
            106.802198, 10.866074, 'landmark'),
        ('independence-palace', 'Dinh Độc Lập', 'landmark', '135', 'Nam Kỳ Khởi Nghĩa', NULL, 'Quận 1',
            106.695370, 10.776998, 'landmark'),
        ('cafe', 'Trulli Café', 'cafe', NULL, NULL, NULL, 'Quận 3',
            106.694273, 10.784304, 'cafe'),
        ('sushi', 'Sushi Gõ', 'restaurant', NULL, NULL, NULL, 'Bình Thạnh',
            106.709550, 10.789361, 'sushi_restaurant'),
        ('museum', 'Bảo tàng Chứng tích Chiến tranh', 'landmark', NULL, NULL, NULL, 'Quận 3',
            106.692222, 10.779408, 'history_museum')
), new_places AS (
    INSERT INTO public.places (data_source, name, category, house_number, street, ward, district, location)
    SELECT 'ci_fixture', name, category, house_number, street, ward, district,
        ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography
    FROM fixture
    WHERE NOT EXISTS (
        SELECT 1 FROM public.place_sources AS source
        WHERE source.source = 'ci_fixture' AND source.source_id = fixture.source_id
    )
    RETURNING id, name
)
INSERT INTO public.place_sources (source, source_id, place_id, source_release, match_method, properties)
SELECT 'ci_fixture', fixture.source_id, new_places.id, 'hcmc-ci', 'created',
    jsonb_build_object('basic_category', fixture.category, 'taxonomy', jsonb_build_object('primary', fixture.tag))
FROM fixture
JOIN new_places USING (name);

SELECT public.refresh_place_search_tags();
ANALYZE public.places, public.place_sources, public.place_search_tags;

COMMIT;
