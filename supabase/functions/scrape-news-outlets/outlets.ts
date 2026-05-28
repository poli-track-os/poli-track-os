// AUTO-GENERATED at deploy time from
//   data/source-catalog/news-outlets-tier1.json
// by scripts/build-news-outlet-bundle.ts
//
// Do not edit by hand. Edit the JSON catalog and regenerate.

export interface Outlet {
  id: string;
  name: string;
  country: string;
  language: string;
  publisher: string;
  ownership_note: string;
  kind: string;
  tier: number;
  rss_feeds: string[];
  permit_body_storage: boolean;
  consortium_corroboration_required: boolean;
  enabled: boolean;
}

export const OUTLETS: Outlet[] = [
  {
    "id": "reuters",
    "name": "Reuters",
    "country": "GB",
    "language": "en",
    "publisher": "Thomson Reuters Corporation",
    "ownership_note": "Publicly listed (NYSE: TRI).",
    "kind": "wire",
    "tier": 1,
    "rss_feeds": [
      "https://www.reutersagency.com/feed/"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "ap",
    "name": "Associated Press",
    "country": "US",
    "language": "en",
    "publisher": "The Associated Press",
    "ownership_note": "Not-for-profit news cooperative.",
    "kind": "wire",
    "tier": 1,
    "rss_feeds": [
      "https://apnews.com/index.rss"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "afp",
    "name": "Agence France-Presse",
    "country": "FR",
    "language": "en",
    "publisher": "Agence France-Presse",
    "ownership_note": "French news agency, sui generis legal status under 1957 statute.",
    "kind": "wire",
    "tier": 1,
    "rss_feeds": [
      "https://www.afp.com/en/rss.xml"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": true
  },
  {
    "id": "bbc",
    "name": "BBC News",
    "country": "GB",
    "language": "en",
    "publisher": "British Broadcasting Corporation",
    "ownership_note": "Public broadcaster funded by UK licence fee.",
    "kind": "broadcaster",
    "tier": 1,
    "rss_feeds": [
      "https://feeds.bbci.co.uk/news/world/rss.xml",
      "https://feeds.bbci.co.uk/news/politics/rss.xml"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": true
  },
  {
    "id": "guardian",
    "name": "The Guardian",
    "country": "GB",
    "language": "en",
    "publisher": "Guardian News & Media (Scott Trust)",
    "ownership_note": "Owned by Scott Trust Ltd, non-profit purpose.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.theguardian.com/world/rss",
      "https://www.theguardian.com/politics/rss"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "ft",
    "name": "Financial Times",
    "country": "GB",
    "language": "en",
    "publisher": "The Financial Times Ltd (Nikkei)",
    "ownership_note": "Owned by Nikkei Inc. since 2015.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.ft.com/world?format=rss"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "economist",
    "name": "The Economist",
    "country": "GB",
    "language": "en",
    "publisher": "The Economist Newspaper Ltd",
    "ownership_note": "Owned by Economist Group; Agnelli family is largest shareholder.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.economist.com/europe/rss.xml",
      "https://www.economist.com/international/rss.xml"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "nyt",
    "name": "The New York Times",
    "country": "US",
    "language": "en",
    "publisher": "The New York Times Company",
    "ownership_note": "Publicly listed (NYSE: NYT); Sulzberger family controls Class B shares.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://rss.nytimes.com/services/xml/rss/nyt/Politics.xml",
      "https://rss.nytimes.com/services/xml/rss/nyt/World.xml"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "wapo",
    "name": "The Washington Post",
    "country": "US",
    "language": "en",
    "publisher": "Nash Holdings (Jeff Bezos)",
    "ownership_note": "Privately owned by Nash Holdings since 2013.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "http://feeds.washingtonpost.com/rss/politics"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "wsj",
    "name": "The Wall Street Journal",
    "country": "US",
    "language": "en",
    "publisher": "Dow Jones & Company (News Corp)",
    "ownership_note": "Owned by News Corp.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://feeds.a.dj.com/rss/RSSWorldNews.xml"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "npr",
    "name": "NPR",
    "country": "US",
    "language": "en",
    "publisher": "National Public Radio",
    "ownership_note": "US public-radio network, member-station funded.",
    "kind": "broadcaster",
    "tier": 1,
    "rss_feeds": [
      "https://feeds.npr.org/1014/rss.xml"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": true
  },
  {
    "id": "politico_eu",
    "name": "Politico Europe",
    "country": "BE",
    "language": "en",
    "publisher": "POLITICO LLC (Axel Springer)",
    "ownership_note": "Owned by Axel Springer SE since 2021.",
    "kind": "eu_specialist",
    "tier": 1,
    "rss_feeds": [
      "https://www.politico.eu/feed/"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "euobserver",
    "name": "EUobserver",
    "country": "BE",
    "language": "en",
    "publisher": "EUobserver ASBL",
    "ownership_note": "Independent non-profit, Brussels-based.",
    "kind": "eu_specialist",
    "tier": 1,
    "rss_feeds": [
      "https://euobserver.com/rss.xml"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "lemonde",
    "name": "Le Monde",
    "country": "FR",
    "language": "fr",
    "publisher": "Le Monde S.A. (Le Monde Group)",
    "ownership_note": "Controlled by Le Monde Libre (Niel, Pigasse, Kretinsky) and the Society of Editors.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.lemonde.fr/politique/rss_full.xml"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "france24",
    "name": "France 24",
    "country": "FR",
    "language": "en",
    "publisher": "France Médias Monde (state public broadcaster)",
    "ownership_note": "French state broadcaster (international service).",
    "kind": "broadcaster",
    "tier": 1,
    "rss_feeds": [
      "https://www.france24.com/en/europe/rss"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "sueddeutsche",
    "name": "Süddeutsche Zeitung",
    "country": "DE",
    "language": "de",
    "publisher": "Süddeutsche Zeitung GmbH",
    "ownership_note": "Owned by Südwestdeutsche Medien Holding.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://rss.sueddeutsche.de/rss/Politik"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "spiegel",
    "name": "Der Spiegel",
    "country": "DE",
    "language": "de",
    "publisher": "SPIEGEL-Verlag Rudolf Augstein",
    "ownership_note": "Staff and Augstein-foundation ownership.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.spiegel.de/politik/index.rss"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "dw",
    "name": "Deutsche Welle (English)",
    "country": "DE",
    "language": "en",
    "publisher": "Deutsche Welle",
    "ownership_note": "German public international broadcaster.",
    "kind": "broadcaster",
    "tier": 1,
    "rss_feeds": [
      "https://rss.dw.com/rdf/rss-en-eu"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": true
  },
  {
    "id": "repubblica",
    "name": "La Repubblica",
    "country": "IT",
    "language": "it",
    "publisher": "GEDI Gruppo Editoriale",
    "ownership_note": "Owned by Exor (Agnelli family).",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.repubblica.it/rss/politica/rss2.0.xml"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "elpais",
    "name": "El País",
    "country": "ES",
    "language": "es",
    "publisher": "Grupo PRISA",
    "ownership_note": "Owned by PRISA.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/espana/portada"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "nrc",
    "name": "NRC Handelsblad",
    "country": "NL",
    "language": "nl",
    "publisher": "NRC Media",
    "ownership_note": "Owned by Mediahuis.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.nrc.nl/rss/"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "publico_pt",
    "name": "Público (Portugal)",
    "country": "PT",
    "language": "pt",
    "publisher": "Público, Comunicação Social S.A.",
    "ownership_note": "Owned by Sonae group.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.publico.pt/rss/politica"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "haaretz",
    "name": "Haaretz (English)",
    "country": "IL",
    "language": "en",
    "publisher": "Haaretz Group",
    "ownership_note": "Privately owned by the Schocken family + Leonid Nevzlin.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.haaretz.com/srv/haaretz-latest-headlines"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "timesofisrael",
    "name": "The Times of Israel",
    "country": "IL",
    "language": "en",
    "publisher": "The Times of Israel",
    "ownership_note": "Privately owned digital newspaper, founded 2012.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.timesofisrael.com/feed/"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "meduza",
    "name": "Meduza (English)",
    "country": "RU",
    "language": "en",
    "publisher": "Meduza Project SIA",
    "ownership_note": "Russian-language independent outlet headquartered in Latvia, exile-based since 2014.",
    "kind": "exile_independent",
    "tier": 1,
    "rss_feeds": [
      "https://meduza.io/rss/en/all"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "novaya_europe",
    "name": "Novaya Gazeta Europe (English)",
    "country": "RU",
    "language": "en",
    "publisher": "Novaya Gazeta Europe",
    "ownership_note": "Successor of Novaya Gazeta (Dmitry Muratov, 2021 Nobel Peace Prize), exile-based.",
    "kind": "exile_independent",
    "tier": 1,
    "rss_feeds": [
      "https://novayagazeta.eu/rss-en"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "scmp",
    "name": "South China Morning Post",
    "country": "HK",
    "language": "en",
    "publisher": "Alibaba Group",
    "ownership_note": "Hong Kong-based English-language daily, owned by Alibaba since 2016. Ownership disclosure must be shown in UI.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.scmp.com/rss/91/feed"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": true,
    "enabled": false
  },
  {
    "id": "hkfp",
    "name": "Hong Kong Free Press",
    "country": "HK",
    "language": "en",
    "publisher": "Hong Kong Free Press HKFP Ltd",
    "ownership_note": "Independent non-profit, founded 2015 in response to press-freedom concerns in Hong Kong.",
    "kind": "exile_independent",
    "tier": 1,
    "rss_feeds": [
      "https://hongkongfp.com/feed/"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "japantimes",
    "name": "The Japan Times",
    "country": "JP",
    "language": "en",
    "publisher": "The Japan Times Ltd",
    "ownership_note": "Owned by News2u Holdings since 2017.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.japantimes.co.jp/feed/"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "nhk_world",
    "name": "NHK World",
    "country": "JP",
    "language": "en",
    "publisher": "Japan Broadcasting Corporation (NHK)",
    "ownership_note": "Japanese public broadcaster (international service).",
    "kind": "broadcaster",
    "tier": 1,
    "rss_feeds": [
      "https://www3.nhk.or.jp/nhkworld/en/news/feeds/"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "thehindu",
    "name": "The Hindu",
    "country": "IN",
    "language": "en",
    "publisher": "Kasturi & Sons Ltd",
    "ownership_note": "Family-owned, Chennai-based.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://www.thehindu.com/news/national/feeder/default.rss"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "indianexpress",
    "name": "The Indian Express",
    "country": "IN",
    "language": "en",
    "publisher": "The Indian Express Group",
    "ownership_note": "Privately owned Indian newspaper of record.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://indianexpress.com/section/political-pulse/feed/"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "folha",
    "name": "Folha de São Paulo",
    "country": "BR",
    "language": "pt",
    "publisher": "Grupo Folha",
    "ownership_note": "Family-owned, Frias group.",
    "kind": "record_of_record",
    "tier": 1,
    "rss_feeds": [
      "https://feeds.folha.uol.com.br/poder/rss091.xml"
    ],
    "permit_body_storage": false,
    "consortium_corroboration_required": false,
    "enabled": false
  },
  {
    "id": "globo_g1",
    "name": "G1 (Globo)",
    "country": "BR",
    "language": "pt",
    "publisher": "Grupo Globo",
    "ownership_note": "Owned by Grupo Globo (Marinho family).",
    "kind": "broadcaster",
    "tier": 1,
    "rss_feeds": [
      "https://g1.globo.com/dynamo/politica/rss2.xml"
    ],
    "permit_body_storage": true,
    "consortium_corroboration_required": false,
    "enabled": false
  }
];
