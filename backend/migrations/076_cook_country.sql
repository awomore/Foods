-- A creator's country, so the feed and discover can stay in the viewer's
-- country when the viewer shares no precise location.
--
-- Without GPS both returned every approved creator on the platform, ranked
-- worldwide: a customer in Accra saw London kitchens priced in pounds. X
-- handles the same gap by falling back to the account's or connection's
-- country, and only to "Worldwide" when there is nothing local; this column
-- is what lets the feed do that.
--
-- users.country_code cannot serve: nothing writes it, and its DEFAULT 'NG'
-- (029) puts every account in Nigeria. A creator's currency is already set
-- from their phone's calling code (068), so the country comes from the same
-- place, longest prefix first (+1876 Jamaica before +1). A local-format
-- number ("0802...") carries no calling code and is placed in Nigeria, as
-- its currency was. The map is generated from utils/countries.js
-- DIAL_BY_COUNTRY; keep them in step. +1 is filed as US: the feed treats
-- the US and Canada as one market, since a number cannot tell them apart.
--
-- New creators get it at onboarding (routes/cooks.js).

ALTER TABLE cook_profiles ADD COLUMN IF NOT EXISTS country_code CHAR(2);

WITH calling_codes (prefix, iso) AS (
  VALUES
    ('+1876', 'JM'),
    ('+1868', 'TT'),
    ('+971', 'AE'),
    ('+244', 'AO'),
    ('+880', 'BD'),
    ('+226', 'BF'),
    ('+229', 'BJ'),
    ('+267', 'BW'),
    ('+243', 'CD'),
    ('+225', 'CI'),
    ('+237', 'CM'),
    ('+238', 'CV'),
    ('+420', 'CZ'),
    ('+213', 'DZ'),
    ('+593', 'EC'),
    ('+251', 'ET'),
    ('+358', 'FI'),
    ('+241', 'GA'),
    ('+233', 'GH'),
    ('+220', 'GM'),
    ('+224', 'GN'),
    ('+502', 'GT'),
    ('+852', 'HK'),
    ('+353', 'IE'),
    ('+972', 'IL'),
    ('+254', 'KE'),
    ('+965', 'KW'),
    ('+231', 'LR'),
    ('+218', 'LY'),
    ('+212', 'MA'),
    ('+261', 'MG'),
    ('+223', 'ML'),
    ('+265', 'MW'),
    ('+258', 'MZ'),
    ('+264', 'NA'),
    ('+227', 'NE'),
    ('+234', 'NG'),
    ('+351', 'PT'),
    ('+974', 'QA'),
    ('+250', 'RW'),
    ('+966', 'SA'),
    ('+249', 'SD'),
    ('+421', 'SK'),
    ('+232', 'SL'),
    ('+221', 'SN'),
    ('+252', 'SO'),
    ('+228', 'TG'),
    ('+216', 'TN'),
    ('+255', 'TZ'),
    ('+380', 'UA'),
    ('+256', 'UG'),
    ('+260', 'ZM'),
    ('+263', 'ZW'),
    ('+54', 'AR'),
    ('+43', 'AT'),
    ('+61', 'AU'),
    ('+32', 'BE'),
    ('+55', 'BR'),
    ('+41', 'CH'),
    ('+56', 'CL'),
    ('+86', 'CN'),
    ('+57', 'CO'),
    ('+53', 'CU'),
    ('+49', 'DE'),
    ('+45', 'DK'),
    ('+20', 'EG'),
    ('+34', 'ES'),
    ('+33', 'FR'),
    ('+44', 'GB'),
    ('+30', 'GR'),
    ('+36', 'HU'),
    ('+62', 'ID'),
    ('+91', 'IN'),
    ('+39', 'IT'),
    ('+81', 'JP'),
    ('+82', 'KR'),
    ('+52', 'MX'),
    ('+60', 'MY'),
    ('+31', 'NL'),
    ('+47', 'NO'),
    ('+64', 'NZ'),
    ('+51', 'PE'),
    ('+63', 'PH'),
    ('+92', 'PK'),
    ('+48', 'PL'),
    ('+40', 'RO'),
    ('+46', 'SE'),
    ('+65', 'SG'),
    ('+66', 'TH'),
    ('+90', 'TR'),
    ('+58', 'VE'),
    ('+84', 'VN'),
    ('+27', 'ZA'),
    ('+7', 'RU'),
    ('+1', 'US')
),
phones AS (
  SELECT cp.id,
         CASE WHEN p.digits LIKE '+%' THEN p.digits ELSE '+' || p.digits END AS e164,
         p.digits
  FROM cook_profiles cp
  JOIN users u ON u.id = cp.user_id
  CROSS JOIN LATERAL (SELECT REGEXP_REPLACE(COALESCE(u.phone, ''), '[^0-9+]', '', 'g') AS digits) p
  WHERE cp.country_code IS NULL AND p.digits <> ''
)
UPDATE cook_profiles cp
SET country_code = CASE
  WHEN ph.digits LIKE '0%' THEN 'NG'
  ELSE (SELECT cc.iso FROM calling_codes cc
        WHERE ph.e164 LIKE cc.prefix || '%'
        ORDER BY length(cc.prefix) DESC LIMIT 1)
END
FROM phones ph
WHERE ph.id = cp.id;

CREATE INDEX IF NOT EXISTS idx_cook_profiles_country_approved
  ON cook_profiles (country_code) WHERE verification_status = 'approved';
