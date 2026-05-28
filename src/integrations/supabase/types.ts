export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      api_keys: {
        Row: {
          created_at: string
          id: string
          key_hash: string
          label: string
          last_used_at: string | null
          notes: string | null
          rate_limit_rpm: number
          revoked_at: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          key_hash: string
          label: string
          last_used_at?: string | null
          notes?: string | null
          rate_limit_rpm?: number
          revoked_at?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          key_hash?: string
          label?: string
          last_used_at?: string | null
          notes?: string | null
          rate_limit_rpm?: number
          revoked_at?: string | null
        }
        Relationships: []
      }
      beneficial_ownership: {
        Row: {
          content_hash: string
          control_type: string | null
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          owned_company_id: string
          owner_actor_id: string | null
          owner_company_id: string | null
          ownership_percent: number | null
          raw_data: Json
          source_url: string | null
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          content_hash?: string
          control_type?: string | null
          created_at?: string
          data_source: string
          fetched_at?: string
          id?: string
          owned_company_id: string
          owner_actor_id?: string | null
          owner_company_id?: string | null
          ownership_percent?: number | null
          raw_data?: Json
          source_url?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          content_hash?: string
          control_type?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          owned_company_id?: string
          owner_actor_id?: string | null
          owner_company_id?: string | null
          ownership_percent?: number | null
          raw_data?: Json
          source_url?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "beneficial_ownership_owned_company_id_fkey"
            columns: ["owned_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "beneficial_ownership_owner_actor_id_fkey"
            columns: ["owner_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "beneficial_ownership_owner_company_id_fkey"
            columns: ["owner_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      claims: {
        Row: {
          data_source: string
          entity_id: string
          extraction_confidence: number | null
          extraction_model: string | null
          id: string
          key: string
          observed_at: string
          source_url: string | null
          superseded_by: string | null
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
          value: Json
          value_type: string
        }
        Insert: {
          data_source: string
          entity_id: string
          extraction_confidence?: number | null
          extraction_model?: string | null
          id?: string
          key: string
          observed_at?: string
          source_url?: string | null
          superseded_by?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value: Json
          value_type: string
        }
        Update: {
          data_source?: string
          entity_id?: string
          extraction_confidence?: number | null
          extraction_model?: string | null
          id?: string
          key?: string
          observed_at?: string
          source_url?: string | null
          superseded_by?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value?: Json
          value_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "claims_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "claims_superseded_by_fkey"
            columns: ["superseded_by"]
            isOneToOne: false
            referencedRelation: "claims"
            referencedColumns: ["id"]
          },
        ]
      }
      cofog_functions: {
        Row: {
          code: string
          color: string | null
          description: string | null
          icon: string | null
          label: string
          sort_order: number
        }
        Insert: {
          code: string
          color?: string | null
          description?: string | null
          icon?: string | null
          label: string
          sort_order: number
        }
        Update: {
          code?: string
          color?: string | null
          description?: string | null
          icon?: string | null
          label?: string
          sort_order?: number
        }
        Relationships: []
      }
      companies: {
        Row: {
          company_number: string | null
          created_at: string
          data_source: string
          dedupe_key: string
          dissolution_date: string | null
          entity_id: string | null
          fetched_at: string
          id: string
          incorporation_date: string | null
          jurisdiction_code: string | null
          legal_form: string | null
          name: string
          normalized_name: string
          raw_data: Json
          registry: string
          sector: string | null
          source_url: string | null
          status: string | null
          updated_at: string
          website: string | null
        }
        Insert: {
          company_number?: string | null
          created_at?: string
          data_source?: string
          dedupe_key: string
          dissolution_date?: string | null
          entity_id?: string | null
          fetched_at?: string
          id?: string
          incorporation_date?: string | null
          jurisdiction_code?: string | null
          legal_form?: string | null
          name: string
          normalized_name: string
          raw_data?: Json
          registry: string
          sector?: string | null
          source_url?: string | null
          status?: string | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          company_number?: string | null
          created_at?: string
          data_source?: string
          dedupe_key?: string
          dissolution_date?: string | null
          entity_id?: string | null
          fetched_at?: string
          id?: string
          incorporation_date?: string | null
          jurisdiction_code?: string | null
          legal_form?: string | null
          name?: string
          normalized_name?: string
          raw_data?: Json
          registry?: string
          sector?: string | null
          source_url?: string | null
          status?: string | null
          updated_at?: string
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "companies_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      company_officers: {
        Row: {
          actor_id: string | null
          company_id: string
          content_hash: string
          created_at: string
          data_source: string
          end_date: string | null
          fetched_at: string
          id: string
          name: string
          raw_data: Json
          role: string
          source_url: string | null
          start_date: string | null
        }
        Insert: {
          actor_id?: string | null
          company_id: string
          content_hash?: string
          created_at?: string
          data_source: string
          end_date?: string | null
          fetched_at?: string
          id?: string
          name: string
          raw_data?: Json
          role: string
          source_url?: string | null
          start_date?: string | null
        }
        Update: {
          actor_id?: string | null
          company_id?: string
          content_hash?: string
          created_at?: string
          data_source?: string
          end_date?: string | null
          fetched_at?: string
          id?: string
          name?: string
          raw_data?: Json
          role?: string
          source_url?: string | null
          start_date?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "company_officers_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_officers_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      country_demographics: {
        Row: {
          area_km2: number | null
          country_code: string
          created_at: string
          data_source: string
          fetched_at: string
          gdp_million_eur: number | null
          gdp_per_capita_eur: number | null
          population: number | null
          source_url: string | null
          updated_at: string
          year: number
        }
        Insert: {
          area_km2?: number | null
          country_code: string
          created_at?: string
          data_source: string
          fetched_at?: string
          gdp_million_eur?: number | null
          gdp_per_capita_eur?: number | null
          population?: number | null
          source_url?: string | null
          updated_at?: string
          year: number
        }
        Update: {
          area_km2?: number | null
          country_code?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          gdp_million_eur?: number | null
          gdp_per_capita_eur?: number | null
          population?: number | null
          source_url?: string | null
          updated_at?: string
          year?: number
        }
        Relationships: []
      }
      country_metadata: {
        Row: {
          area_km2: number | null
          capital: string | null
          coordinates: Json | null
          country_code: string
          country_name: string
          created_at: string
          description: string | null
          entity_id: string | null
          flag_emoji: string
          flag_image_url: string | null
          head_of_government: string | null
          head_of_state: string | null
          locator_map_url: string | null
          officeholders: Json
          population: number | null
          source_updated_at: string
          summary: string | null
          updated_at: string
          wikipedia_title: string | null
          wikipedia_url: string | null
        }
        Insert: {
          area_km2?: number | null
          capital?: string | null
          coordinates?: Json | null
          country_code: string
          country_name: string
          created_at?: string
          description?: string | null
          entity_id?: string | null
          flag_emoji: string
          flag_image_url?: string | null
          head_of_government?: string | null
          head_of_state?: string | null
          locator_map_url?: string | null
          officeholders?: Json
          population?: number | null
          source_updated_at?: string
          summary?: string | null
          updated_at?: string
          wikipedia_title?: string | null
          wikipedia_url?: string | null
        }
        Update: {
          area_km2?: number | null
          capital?: string | null
          coordinates?: Json | null
          country_code?: string
          country_name?: string
          created_at?: string
          description?: string | null
          entity_id?: string | null
          flag_emoji?: string
          flag_image_url?: string | null
          head_of_government?: string | null
          head_of_state?: string | null
          locator_map_url?: string | null
          officeholders?: Json
          population?: number | null
          source_updated_at?: string
          summary?: string | null
          updated_at?: string
          wikipedia_title?: string | null
          wikipedia_url?: string | null
        }
        Relationships: []
      }
      data_sources: {
        Row: {
          base_url: string | null
          created_at: string
          description: string | null
          id: string
          is_active: boolean | null
          last_synced_at: string | null
          name: string
          source_type: Database["public"]["Enums"]["data_source_type"]
          total_records: number | null
        }
        Insert: {
          base_url?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          last_synced_at?: string | null
          name: string
          source_type: Database["public"]["Enums"]["data_source_type"]
          total_records?: number | null
        }
        Update: {
          base_url?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          last_synced_at?: string | null
          name?: string
          source_type?: Database["public"]["Enums"]["data_source_type"]
          total_records?: number | null
        }
        Relationships: []
      }
      entities: {
        Row: {
          canonical_name: string
          created_at: string
          first_seen_at: string
          id: string
          kind: string
          last_seen_at: string
          slug: string
          summary: string | null
          updated_at: string
        }
        Insert: {
          canonical_name: string
          created_at?: string
          first_seen_at?: string
          id?: string
          kind: string
          last_seen_at?: string
          slug: string
          summary?: string | null
          updated_at?: string
        }
        Update: {
          canonical_name?: string
          created_at?: string
          first_seen_at?: string
          id?: string
          kind?: string
          last_seen_at?: string
          slug?: string
          summary?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      entity_aliases: {
        Row: {
          created_at: string
          entity_id: string
          id: string
          scheme: string
          source: string | null
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
          value: string
        }
        Insert: {
          created_at?: string
          entity_id: string
          id?: string
          scheme: string
          source?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value: string
        }
        Update: {
          created_at?: string
          entity_id?: string
          id?: string
          scheme?: string
          source?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "entity_aliases_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      government_expenditure: {
        Row: {
          amount_million_eur: number | null
          cofog_code: string
          cofog_label: string
          country_code: string
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          is_provisional: boolean
          na_item: string
          pct_of_gdp: number | null
          pct_of_total_expenditure: number | null
          sector: string
          source_url: string | null
          updated_at: string
          year: number
        }
        Insert: {
          amount_million_eur?: number | null
          cofog_code: string
          cofog_label: string
          country_code: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          is_provisional?: boolean
          na_item?: string
          pct_of_gdp?: number | null
          pct_of_total_expenditure?: number | null
          sector?: string
          source_url?: string | null
          updated_at?: string
          year: number
        }
        Update: {
          amount_million_eur?: number | null
          cofog_code?: string
          cofog_label?: string
          country_code?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          is_provisional?: boolean
          na_item?: string
          pct_of_gdp?: number | null
          pct_of_total_expenditure?: number | null
          sector?: string
          source_url?: string | null
          updated_at?: string
          year?: number
        }
        Relationships: []
      }
      influence_actors: {
        Row: {
          actor_kind: string
          country_code: string | null
          country_name: string | null
          created_at: string
          data_source: string
          description: string | null
          entity_id: string | null
          external_id: string | null
          fetched_at: string
          id: string
          is_pep: boolean
          is_state_linked: boolean
          jurisdiction: string | null
          name: string
          normalized_name: string
          raw_data: Json
          sector: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string
          website: string | null
        }
        Insert: {
          actor_kind: string
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source: string
          description?: string | null
          entity_id?: string | null
          external_id?: string | null
          fetched_at?: string
          id?: string
          is_pep?: boolean
          is_state_linked?: boolean
          jurisdiction?: string | null
          name: string
          normalized_name: string
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          actor_kind?: string
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source?: string
          description?: string | null
          entity_id?: string | null
          external_id?: string | null
          fetched_at?: string
          id?: string
          is_pep?: boolean
          is_state_linked?: boolean
          jurisdiction?: string | null
          name?: string
          normalized_name?: string
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_actors_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_clients: {
        Row: {
          actor_id: string | null
          client_kind: string
          company_id: string | null
          country_code: string | null
          country_name: string | null
          created_at: string
          data_source: string
          entity_id: string | null
          external_client_id: string | null
          fetched_at: string
          id: string
          is_foreign_principal: boolean
          name: string
          normalized_name: string
          principal_country_code: string | null
          principal_country_name: string | null
          raw_data: Json
          sector: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string
        }
        Insert: {
          actor_id?: string | null
          client_kind?: string
          company_id?: string | null
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source: string
          entity_id?: string | null
          external_client_id?: string | null
          fetched_at?: string
          id?: string
          is_foreign_principal?: boolean
          name: string
          normalized_name: string
          principal_country_code?: string | null
          principal_country_name?: string | null
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
        }
        Update: {
          actor_id?: string | null
          client_kind?: string
          company_id?: string | null
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source?: string
          entity_id?: string | null
          external_client_id?: string | null
          fetched_at?: string
          id?: string
          is_foreign_principal?: boolean
          name?: string
          normalized_name?: string
          principal_country_code?: string | null
          principal_country_name?: string | null
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "influence_clients_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_clients_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_clients_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_contacts: {
        Row: {
          client_id: string | null
          contact_date: string | null
          contact_type: string
          content_hash: string
          created_at: string
          data_source: string
          fetched_at: string
          filing_id: string | null
          id: string
          lobby_actor_id: string | null
          location: string | null
          raw_data: Json
          source_url: string | null
          subject: string | null
          target_actor_id: string | null
          target_country_code: string | null
          target_institution: string | null
          target_name: string | null
          target_politician_id: string | null
          trust_level: number | null
        }
        Insert: {
          client_id?: string | null
          contact_date?: string | null
          contact_type?: string
          content_hash?: string
          created_at?: string
          data_source: string
          fetched_at?: string
          filing_id?: string | null
          id?: string
          lobby_actor_id?: string | null
          location?: string | null
          raw_data?: Json
          source_url?: string | null
          subject?: string | null
          target_actor_id?: string | null
          target_country_code?: string | null
          target_institution?: string | null
          target_name?: string | null
          target_politician_id?: string | null
          trust_level?: number | null
        }
        Update: {
          client_id?: string | null
          contact_date?: string | null
          contact_type?: string
          content_hash?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          filing_id?: string | null
          id?: string
          lobby_actor_id?: string | null
          location?: string | null
          raw_data?: Json
          source_url?: string | null
          subject?: string | null
          target_actor_id?: string | null
          target_country_code?: string | null
          target_institution?: string | null
          target_name?: string | null
          target_politician_id?: string | null
          trust_level?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "influence_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_filing_id_fkey"
            columns: ["filing_id"]
            isOneToOne: false
            referencedRelation: "influence_filings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_lobby_actor_id_fkey"
            columns: ["lobby_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_target_actor_id_fkey"
            columns: ["target_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_target_politician_id_fkey"
            columns: ["target_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "influence_contacts_target_politician_id_fkey"
            columns: ["target_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_target_politician_id_fkey"
            columns: ["target_politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_filings: {
        Row: {
          amount_high: number | null
          amount_low: number | null
          amount_reported: number | null
          client_id: string | null
          client_name: string | null
          created_at: string
          currency: string
          data_source: string
          description: string | null
          fetched_at: string
          filing_id: string
          filing_type: string
          id: string
          issue_areas: string[]
          period_end: string | null
          period_start: string | null
          principal_country_code: string | null
          principal_country_name: string | null
          quarter: number | null
          raw_data: Json
          registrant_actor_id: string | null
          registrant_name: string | null
          source_url: string | null
          target_institutions: string[]
          trust_level: number | null
          updated_at: string
          year: number | null
        }
        Insert: {
          amount_high?: number | null
          amount_low?: number | null
          amount_reported?: number | null
          client_id?: string | null
          client_name?: string | null
          created_at?: string
          currency?: string
          data_source: string
          description?: string | null
          fetched_at?: string
          filing_id: string
          filing_type: string
          id?: string
          issue_areas?: string[]
          period_end?: string | null
          period_start?: string | null
          principal_country_code?: string | null
          principal_country_name?: string | null
          quarter?: number | null
          raw_data?: Json
          registrant_actor_id?: string | null
          registrant_name?: string | null
          source_url?: string | null
          target_institutions?: string[]
          trust_level?: number | null
          updated_at?: string
          year?: number | null
        }
        Update: {
          amount_high?: number | null
          amount_low?: number | null
          amount_reported?: number | null
          client_id?: string | null
          client_name?: string | null
          created_at?: string
          currency?: string
          data_source?: string
          description?: string | null
          fetched_at?: string
          filing_id?: string
          filing_type?: string
          id?: string
          issue_areas?: string[]
          period_end?: string | null
          period_start?: string | null
          principal_country_code?: string | null
          principal_country_name?: string | null
          quarter?: number | null
          raw_data?: Json
          registrant_actor_id?: string | null
          registrant_name?: string | null
          source_url?: string | null
          target_institutions?: string[]
          trust_level?: number | null
          updated_at?: string
          year?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_filings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "influence_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_filings_registrant_actor_id_fkey"
            columns: ["registrant_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_money: {
        Row: {
          amount_exact: number | null
          amount_high: number | null
          amount_low: number | null
          content_hash: string
          created_at: string
          currency: string
          data_source: string
          description: string | null
          fetched_at: string
          filing_id: string | null
          id: string
          money_type: string
          payer_actor_id: string | null
          payer_client_id: string | null
          period_end: string | null
          period_start: string | null
          raw_data: Json
          recipient_actor_id: string | null
          recipient_company_id: string | null
          source_url: string | null
          trust_level: number | null
        }
        Insert: {
          amount_exact?: number | null
          amount_high?: number | null
          amount_low?: number | null
          content_hash?: string
          created_at?: string
          currency?: string
          data_source: string
          description?: string | null
          fetched_at?: string
          filing_id?: string | null
          id?: string
          money_type: string
          payer_actor_id?: string | null
          payer_client_id?: string | null
          period_end?: string | null
          period_start?: string | null
          raw_data?: Json
          recipient_actor_id?: string | null
          recipient_company_id?: string | null
          source_url?: string | null
          trust_level?: number | null
        }
        Update: {
          amount_exact?: number | null
          amount_high?: number | null
          amount_low?: number | null
          content_hash?: string
          created_at?: string
          currency?: string
          data_source?: string
          description?: string | null
          fetched_at?: string
          filing_id?: string | null
          id?: string
          money_type?: string
          payer_actor_id?: string | null
          payer_client_id?: string | null
          period_end?: string | null
          period_start?: string | null
          raw_data?: Json
          recipient_actor_id?: string | null
          recipient_company_id?: string | null
          source_url?: string | null
          trust_level?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_money_filing_id_fkey"
            columns: ["filing_id"]
            isOneToOne: false
            referencedRelation: "influence_filings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_payer_actor_id_fkey"
            columns: ["payer_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_payer_client_id_fkey"
            columns: ["payer_client_id"]
            isOneToOne: false
            referencedRelation: "influence_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_recipient_actor_id_fkey"
            columns: ["recipient_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_recipient_company_id_fkey"
            columns: ["recipient_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      lobby_meetings: {
        Row: {
          commissioner_org: string | null
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          lobby_id: string | null
          meeting_date: string
          politician_id: string | null
          role_of_politician: string | null
          source_url: string | null
          subject: string | null
        }
        Insert: {
          commissioner_org?: string | null
          created_at?: string
          data_source: string
          fetched_at?: string
          id?: string
          lobby_id?: string | null
          meeting_date: string
          politician_id?: string | null
          role_of_politician?: string | null
          source_url?: string | null
          subject?: string | null
        }
        Update: {
          commissioner_org?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          lobby_id?: string | null
          meeting_date?: string
          politician_id?: string | null
          role_of_politician?: string | null
          source_url?: string | null
          subject?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lobby_meetings_lobby_id_fkey"
            columns: ["lobby_id"]
            isOneToOne: false
            referencedRelation: "lobby_organisations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lobby_meetings_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "lobby_meetings_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lobby_meetings_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      lobby_organisations: {
        Row: {
          accreditation_count: number | null
          category: string | null
          country_of_hq: string | null
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          last_updated_tr: string | null
          legal_name: string | null
          name: string
          registered_at: string | null
          source_url: string | null
          subcategory: string | null
          transparency_id: string
          updated_at: string
          website: string | null
        }
        Insert: {
          accreditation_count?: number | null
          category?: string | null
          country_of_hq?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          last_updated_tr?: string | null
          legal_name?: string | null
          name: string
          registered_at?: string | null
          source_url?: string | null
          subcategory?: string | null
          transparency_id: string
          updated_at?: string
          website?: string | null
        }
        Update: {
          accreditation_count?: number | null
          category?: string | null
          country_of_hq?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          last_updated_tr?: string | null
          legal_name?: string | null
          name?: string
          registered_at?: string | null
          source_url?: string | null
          subcategory?: string | null
          transparency_id?: string
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      lobby_spend: {
        Row: {
          category_breakdown: Json | null
          created_at: string
          data_source: string
          declared_amount_eur_high: number | null
          declared_amount_eur_low: number | null
          fetched_at: string
          full_time_equivalents: number | null
          id: string
          lobby_id: string
          source_url: string | null
          year: number
        }
        Insert: {
          category_breakdown?: Json | null
          created_at?: string
          data_source: string
          declared_amount_eur_high?: number | null
          declared_amount_eur_low?: number | null
          fetched_at?: string
          full_time_equivalents?: number | null
          id?: string
          lobby_id: string
          source_url?: string | null
          year: number
        }
        Update: {
          category_breakdown?: Json | null
          created_at?: string
          data_source?: string
          declared_amount_eur_high?: number | null
          declared_amount_eur_low?: number | null
          fetched_at?: string
          full_time_equivalents?: number | null
          id?: string
          lobby_id?: string
          source_url?: string | null
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "lobby_spend_lobby_id_fkey"
            columns: ["lobby_id"]
            isOneToOne: false
            referencedRelation: "lobby_organisations"
            referencedColumns: ["id"]
          },
        ]
      }
      political_events: {
        Row: {
          created_at: string
          description: string | null
          diff_added: string | null
          diff_removed: string | null
          entities: string[] | null
          event_timestamp: string
          event_type: Database["public"]["Enums"]["political_event_type"]
          evidence_count: number | null
          extraction_confidence: number | null
          extraction_model: string | null
          hash: string
          id: string
          pending_review: boolean
          politician_id: string
          raw_data: Json | null
          sentiment: Database["public"]["Enums"]["sentiment_type"] | null
          source: Database["public"]["Enums"]["data_source_type"] | null
          source_handle: string | null
          source_url: string | null
          title: string
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          created_at?: string
          description?: string | null
          diff_added?: string | null
          diff_removed?: string | null
          entities?: string[] | null
          event_timestamp?: string
          event_type: Database["public"]["Enums"]["political_event_type"]
          evidence_count?: number | null
          extraction_confidence?: number | null
          extraction_model?: string | null
          hash?: string
          id?: string
          pending_review?: boolean
          politician_id: string
          raw_data?: Json | null
          sentiment?: Database["public"]["Enums"]["sentiment_type"] | null
          source?: Database["public"]["Enums"]["data_source_type"] | null
          source_handle?: string | null
          source_url?: string | null
          title: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          created_at?: string
          description?: string | null
          diff_added?: string | null
          diff_removed?: string | null
          entities?: string[] | null
          event_timestamp?: string
          event_type?: Database["public"]["Enums"]["political_event_type"]
          evidence_count?: number | null
          extraction_confidence?: number | null
          extraction_model?: string | null
          hash?: string
          id?: string
          pending_review?: boolean
          politician_id?: string
          raw_data?: Json | null
          sentiment?: Database["public"]["Enums"]["sentiment_type"] | null
          source?: Database["public"]["Enums"]["data_source_type"] | null
          source_handle?: string | null
          source_url?: string | null
          title?: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "political_events_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "political_events_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "political_events_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_associations: {
        Row: {
          associate_id: string
          context: string | null
          created_at: string
          id: string
          is_domestic: boolean
          politician_id: string
          relationship_type: string
          strength: number
        }
        Insert: {
          associate_id: string
          context?: string | null
          created_at?: string
          id?: string
          is_domestic?: boolean
          politician_id: string
          relationship_type?: string
          strength?: number
        }
        Update: {
          associate_id?: string
          context?: string | null
          created_at?: string
          id?: string
          is_domestic?: boolean
          politician_id?: string
          relationship_type?: string
          strength?: number
        }
        Relationships: [
          {
            foreignKeyName: "politician_associations_associate_id_fkey"
            columns: ["associate_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_associations_associate_id_fkey"
            columns: ["associate_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_associations_associate_id_fkey"
            columns: ["associate_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_associations_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_associations_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_associations_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_finances: {
        Row: {
          annual_salary: number | null
          created_at: string
          currency: string | null
          declaration_year: number | null
          declared_assets: number | null
          declared_debt: number | null
          id: string
          notes: string | null
          politician_id: string
          property_value: number | null
          salary_source: string | null
          side_income: number | null
          updated_at: string
        }
        Insert: {
          annual_salary?: number | null
          created_at?: string
          currency?: string | null
          declaration_year?: number | null
          declared_assets?: number | null
          declared_debt?: number | null
          id?: string
          notes?: string | null
          politician_id: string
          property_value?: number | null
          salary_source?: string | null
          side_income?: number | null
          updated_at?: string
        }
        Update: {
          annual_salary?: number | null
          created_at?: string
          currency?: string | null
          declaration_year?: number | null
          declared_assets?: number | null
          declared_debt?: number | null
          id?: string
          notes?: string | null
          politician_id?: string
          property_value?: number | null
          salary_source?: string | null
          side_income?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "politician_finances_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_finances_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_finances_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_investments: {
        Row: {
          company_name: string
          created_at: string
          currency: string | null
          disclosure_date: string | null
          estimated_value: number | null
          id: string
          investment_type: string
          is_active: boolean | null
          notes: string | null
          politician_id: string
          sector: string | null
        }
        Insert: {
          company_name: string
          created_at?: string
          currency?: string | null
          disclosure_date?: string | null
          estimated_value?: number | null
          id?: string
          investment_type?: string
          is_active?: boolean | null
          notes?: string | null
          politician_id: string
          sector?: string | null
        }
        Update: {
          company_name?: string
          created_at?: string
          currency?: string | null
          disclosure_date?: string | null
          estimated_value?: number | null
          id?: string
          investment_type?: string
          is_active?: boolean | null
          notes?: string | null
          politician_id?: string
          sector?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "politician_investments_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_investments_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_investments_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_positions: {
        Row: {
          created_at: string
          data_source: string | null
          defense_priority: number | null
          economic_score: number | null
          economy_priority: number | null
          education_priority: number | null
          environment_priority: number | null
          environmental_score: number | null
          eu_integration_score: number | null
          healthcare_priority: number | null
          id: string
          ideology_label: string | null
          immigration_score: number | null
          justice_priority: number | null
          key_positions: Json | null
          politician_id: string
          science_priority: number | null
          social_score: number | null
          social_welfare_priority: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          data_source?: string | null
          defense_priority?: number | null
          economic_score?: number | null
          economy_priority?: number | null
          education_priority?: number | null
          environment_priority?: number | null
          environmental_score?: number | null
          eu_integration_score?: number | null
          healthcare_priority?: number | null
          id?: string
          ideology_label?: string | null
          immigration_score?: number | null
          justice_priority?: number | null
          key_positions?: Json | null
          politician_id: string
          science_priority?: number | null
          social_score?: number | null
          social_welfare_priority?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          data_source?: string | null
          defense_priority?: number | null
          economic_score?: number | null
          economy_priority?: number | null
          education_priority?: number | null
          environment_priority?: number | null
          environmental_score?: number | null
          eu_integration_score?: number | null
          healthcare_priority?: number | null
          id?: string
          ideology_label?: string | null
          immigration_score?: number | null
          justice_priority?: number | null
          key_positions?: Json | null
          politician_id?: string
          science_priority?: number | null
          social_score?: number | null
          social_welfare_priority?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "politician_positions_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: true
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_positions_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: true
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_positions_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: true
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politicians: {
        Row: {
          biography: string | null
          birth_year: number | null
          committees: string[] | null
          continent: string | null
          country_code: string
          country_name: string
          created_at: string
          data_source: Database["public"]["Enums"]["data_source_type"] | null
          enriched_at: string | null
          entity_id: string | null
          external_id: string | null
          id: string
          in_office_since: string | null
          jurisdiction: string | null
          name: string
          party_abbreviation: string | null
          party_name: string | null
          photo_url: string | null
          role: string | null
          source_attribution: Json
          source_url: string | null
          twitter_handle: string | null
          updated_at: string
          wikipedia_data: Json | null
          wikipedia_image_url: string | null
          wikipedia_summary: string | null
          wikipedia_url: string | null
        }
        Insert: {
          biography?: string | null
          birth_year?: number | null
          committees?: string[] | null
          continent?: string | null
          country_code: string
          country_name: string
          created_at?: string
          data_source?: Database["public"]["Enums"]["data_source_type"] | null
          enriched_at?: string | null
          entity_id?: string | null
          external_id?: string | null
          id?: string
          in_office_since?: string | null
          jurisdiction?: string | null
          name: string
          party_abbreviation?: string | null
          party_name?: string | null
          photo_url?: string | null
          role?: string | null
          source_attribution?: Json
          source_url?: string | null
          twitter_handle?: string | null
          updated_at?: string
          wikipedia_data?: Json | null
          wikipedia_image_url?: string | null
          wikipedia_summary?: string | null
          wikipedia_url?: string | null
        }
        Update: {
          biography?: string | null
          birth_year?: number | null
          committees?: string[] | null
          continent?: string | null
          country_code?: string
          country_name?: string
          created_at?: string
          data_source?: Database["public"]["Enums"]["data_source_type"] | null
          enriched_at?: string | null
          entity_id?: string | null
          external_id?: string | null
          id?: string
          in_office_since?: string | null
          jurisdiction?: string | null
          name?: string
          party_abbreviation?: string | null
          party_name?: string | null
          photo_url?: string | null
          role?: string | null
          source_attribution?: Json
          source_url?: string | null
          twitter_handle?: string | null
          updated_at?: string
          wikipedia_data?: Json | null
          wikipedia_image_url?: string | null
          wikipedia_summary?: string | null
          wikipedia_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "politicians_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      proposal_vote_events: {
        Row: {
          absent_count: number | null
          abstain_count: number | null
          against_count: number | null
          chamber: string | null
          created_at: string
          for_count: number | null
          happened_at: string | null
          id: string
          proposal_id: string
          quorum_reached: boolean | null
          quorum_required: number | null
          result: string | null
          source_event_id: string
          source_payload: Json
          source_url: string | null
          total_cast: number | null
          total_eligible: number | null
          updated_at: string
          vote_method: string | null
        }
        Insert: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          chamber?: string | null
          created_at?: string
          for_count?: number | null
          happened_at?: string | null
          id?: string
          proposal_id: string
          quorum_reached?: boolean | null
          quorum_required?: number | null
          result?: string | null
          source_event_id: string
          source_payload?: Json
          source_url?: string | null
          total_cast?: number | null
          total_eligible?: number | null
          updated_at?: string
          vote_method?: string | null
        }
        Update: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          chamber?: string | null
          created_at?: string
          for_count?: number | null
          happened_at?: string | null
          id?: string
          proposal_id?: string
          quorum_reached?: boolean | null
          quorum_required?: number | null
          result?: string | null
          source_event_id?: string
          source_payload?: Json
          source_url?: string | null
          total_cast?: number | null
          total_eligible?: number | null
          updated_at?: string
          vote_method?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "proposal_vote_events_proposal_id_fkey"
            columns: ["proposal_id"]
            isOneToOne: false
            referencedRelation: "proposals"
            referencedColumns: ["id"]
          },
        ]
      }
      proposal_vote_groups: {
        Row: {
          absent_count: number | null
          abstain_count: number | null
          against_count: number | null
          created_at: string
          event_id: string
          for_count: number | null
          group_name: string
          group_type: string
          id: string
          proposal_id: string
          source_group_id: string
          source_payload: Json
          updated_at: string
        }
        Insert: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          created_at?: string
          event_id: string
          for_count?: number | null
          group_name: string
          group_type: string
          id?: string
          proposal_id: string
          source_group_id: string
          source_payload?: Json
          updated_at?: string
        }
        Update: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          created_at?: string
          event_id?: string
          for_count?: number | null
          group_name?: string
          group_type?: string
          id?: string
          proposal_id?: string
          source_group_id?: string
          source_payload?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "proposal_vote_groups_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "proposal_vote_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_groups_proposal_id_fkey"
            columns: ["proposal_id"]
            isOneToOne: false
            referencedRelation: "proposals"
            referencedColumns: ["id"]
          },
        ]
      }
      proposal_vote_records: {
        Row: {
          confidence: number | null
          created_at: string
          event_id: string
          id: string
          party: string | null
          politician_id: string | null
          proposal_id: string
          source_payload: Json
          source_record_id: string
          updated_at: string
          vote_position: string
          voter_name: string
        }
        Insert: {
          confidence?: number | null
          created_at?: string
          event_id: string
          id?: string
          party?: string | null
          politician_id?: string | null
          proposal_id: string
          source_payload?: Json
          source_record_id: string
          updated_at?: string
          vote_position: string
          voter_name: string
        }
        Update: {
          confidence?: number | null
          created_at?: string
          event_id?: string
          id?: string
          party?: string | null
          politician_id?: string | null
          proposal_id?: string
          source_payload?: Json
          source_record_id?: string
          updated_at?: string
          vote_position?: string
          voter_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "proposal_vote_records_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "proposal_vote_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_records_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "proposal_vote_records_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_records_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_records_proposal_id_fkey"
            columns: ["proposal_id"]
            isOneToOne: false
            referencedRelation: "proposals"
            referencedColumns: ["id"]
          },
        ]
      }
      proposals: {
        Row: {
          affected_laws: string[] | null
          country_code: string
          country_name: string
          created_at: string
          data_source: string
          entity_id: string | null
          evidence_count: number | null
          id: string
          jurisdiction: string
          official_title: string | null
          policy_area: string | null
          proposal_type: string
          source_url: string | null
          sponsors: string[] | null
          status: string
          submitted_date: string
          summary: string | null
          title: string
          updated_at: string
          vote_date: string | null
        }
        Insert: {
          affected_laws?: string[] | null
          country_code?: string
          country_name?: string
          created_at?: string
          data_source?: string
          entity_id?: string | null
          evidence_count?: number | null
          id?: string
          jurisdiction?: string
          official_title?: string | null
          policy_area?: string | null
          proposal_type?: string
          source_url?: string | null
          sponsors?: string[] | null
          status?: string
          submitted_date?: string
          summary?: string | null
          title: string
          updated_at?: string
          vote_date?: string | null
        }
        Update: {
          affected_laws?: string[] | null
          country_code?: string
          country_name?: string
          created_at?: string
          data_source?: string
          entity_id?: string | null
          evidence_count?: number | null
          id?: string
          jurisdiction?: string
          official_title?: string | null
          policy_area?: string | null
          proposal_type?: string
          source_url?: string | null
          sponsors?: string[] | null
          status?: string
          submitted_date?: string
          summary?: string | null
          title?: string
          updated_at?: string
          vote_date?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "proposals_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      public_affiliations: {
        Row: {
          affiliation_actor_id: string | null
          affiliation_entity_id: string | null
          affiliation_label: string
          affiliation_type: string
          claim_text: string | null
          confidence: number | null
          content_hash: string
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          raw_data: Json
          review_status: string
          reviewed_at: string | null
          reviewed_by: string | null
          source_title: string | null
          source_url: string
          subject_actor_id: string | null
          subject_politician_id: string | null
          trust_level: number | null
          updated_at: string
          visible: boolean
        }
        Insert: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label: string
          affiliation_type: string
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string
          created_at?: string
          data_source: string
          fetched_at?: string
          id?: string
          raw_data?: Json
          review_status?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url: string
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string
          visible?: boolean
        }
        Update: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label?: string
          affiliation_type?: string
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          raw_data?: Json
          review_status?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url?: string
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "public_affiliations_affiliation_actor_id_fkey"
            columns: ["affiliation_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_affiliation_entity_id_fkey"
            columns: ["affiliation_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_actor_id_fkey"
            columns: ["subject_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      public_office_compensation: {
        Row: {
          amount: number
          annual_amount: number
          annual_amount_eur: number | null
          chamber_id: string | null
          country_code: string
          country_name: string
          created_at: string
          currency: string
          date_to: string | null
          effective_date: string
          id: string
          jurisdiction: string
          notes: string | null
          office_title: string
          office_type: string
          period: string
          raw_data: Json
          role_patterns: string[]
          source_label: string
          source_type: string
          source_url: string
          trust_level: number
          updated_at: string
          year: number
        }
        Insert: {
          amount: number
          annual_amount: number
          annual_amount_eur?: number | null
          chamber_id?: string | null
          country_code: string
          country_name: string
          created_at?: string
          currency: string
          date_to?: string | null
          effective_date: string
          id?: string
          jurisdiction?: string
          notes?: string | null
          office_title: string
          office_type: string
          period?: string
          raw_data?: Json
          role_patterns?: string[]
          source_label: string
          source_type?: string
          source_url: string
          trust_level?: number
          updated_at?: string
          year: number
        }
        Update: {
          amount?: number
          annual_amount?: number
          annual_amount_eur?: number | null
          chamber_id?: string | null
          country_code?: string
          country_name?: string
          created_at?: string
          currency?: string
          date_to?: string | null
          effective_date?: string
          id?: string
          jurisdiction?: string
          notes?: string | null
          office_title?: string
          office_type?: string
          period?: string
          raw_data?: Json
          role_patterns?: string[]
          source_label?: string
          source_type?: string
          source_url?: string
          trust_level?: number
          updated_at?: string
          year?: number
        }
        Relationships: []
      }
      raw_news_articles: {
        Row: {
          body_content_hash: string | null
          body_fetched_at: string | null
          body_license_note: string | null
          body_text: string | null
          candidate_entity_ids: string[]
          candidate_politician_ids: string[]
          fetched_at: string
          id: string
          language: string | null
          outlet_country: string | null
          outlet_id: string
          outlet_tier: number
          processed_at: string | null
          processing_error: string | null
          published_at: string | null
          raw_payload: Json
          source_id: string | null
          summary: string | null
          title: string
          url: string
        }
        Insert: {
          body_content_hash?: string | null
          body_fetched_at?: string | null
          body_license_note?: string | null
          body_text?: string | null
          candidate_entity_ids?: string[]
          candidate_politician_ids?: string[]
          fetched_at?: string
          id?: string
          language?: string | null
          outlet_country?: string | null
          outlet_id: string
          outlet_tier?: number
          processed_at?: string | null
          processing_error?: string | null
          published_at?: string | null
          raw_payload?: Json
          source_id?: string | null
          summary?: string | null
          title: string
          url: string
        }
        Update: {
          body_content_hash?: string | null
          body_fetched_at?: string | null
          body_license_note?: string | null
          body_text?: string | null
          candidate_entity_ids?: string[]
          candidate_politician_ids?: string[]
          fetched_at?: string
          id?: string
          language?: string | null
          outlet_country?: string | null
          outlet_id?: string
          outlet_tier?: number
          processed_at?: string | null
          processing_error?: string | null
          published_at?: string | null
          raw_payload?: Json
          source_id?: string | null
          summary?: string | null
          title?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "raw_news_articles_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "sources"
            referencedColumns: ["id"]
          },
        ]
      }
      raw_tweets: {
        Row: {
          archive_source: string
          body: string
          fetched_at: string
          handle: string
          id: string
          in_reply_to: string | null
          lang: string | null
          politician_id: string | null
          posted_at: string | null
          processed_at: string | null
          retweet_of: string | null
          source_url: string | null
          tweet_id: string
        }
        Insert: {
          archive_source: string
          body: string
          fetched_at?: string
          handle: string
          id?: string
          in_reply_to?: string | null
          lang?: string | null
          politician_id?: string | null
          posted_at?: string | null
          processed_at?: string | null
          retweet_of?: string | null
          source_url?: string | null
          tweet_id: string
        }
        Update: {
          archive_source?: string
          body?: string
          fetched_at?: string
          handle?: string
          id?: string
          in_reply_to?: string | null
          lang?: string | null
          politician_id?: string | null
          posted_at?: string | null
          processed_at?: string | null
          retweet_of?: string | null
          source_url?: string | null
          tweet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "raw_tweets_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "raw_tweets_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "raw_tweets_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      relationships: {
        Row: {
          context: string | null
          data_source: string
          id: string
          object_id: string
          observed_at: string
          pending_review: boolean
          predicate: string
          role: string | null
          source_url: string | null
          strength: number | null
          subject_id: string
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          context?: string | null
          data_source: string
          id?: string
          object_id: string
          observed_at?: string
          pending_review?: boolean
          predicate: string
          role?: string | null
          source_url?: string | null
          strength?: number | null
          subject_id: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          context?: string | null
          data_source?: string
          id?: string
          object_id?: string
          observed_at?: string
          pending_review?: boolean
          predicate?: string
          role?: string | null
          source_url?: string | null
          strength?: number | null
          subject_id?: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "relationships_object_id_fkey"
            columns: ["object_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "relationships_subject_id_fkey"
            columns: ["subject_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      review_queue: {
        Row: {
          created_at: string
          decision: string
          id: string
          reviewed_at: string | null
          reviewed_by: string | null
          reviewer_notes: string | null
          target_id: string
          target_table: string
        }
        Insert: {
          created_at?: string
          decision: string
          id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_notes?: string | null
          target_id: string
          target_table: string
        }
        Update: {
          created_at?: string
          decision?: string
          id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_notes?: string | null
          target_id?: string
          target_table?: string
        }
        Relationships: []
      }
      scrape_runs: {
        Row: {
          completed_at: string | null
          duration_seconds: number | null
          error_message: string | null
          id: string
          parent_run_id: string | null
          records_created: number | null
          records_fetched: number | null
          records_updated: number | null
          source_id: string | null
          source_type: Database["public"]["Enums"]["data_source_type"]
          started_at: string
          status: string
        }
        Insert: {
          completed_at?: string | null
          duration_seconds?: number | null
          error_message?: string | null
          id?: string
          parent_run_id?: string | null
          records_created?: number | null
          records_fetched?: number | null
          records_updated?: number | null
          source_id?: string | null
          source_type: Database["public"]["Enums"]["data_source_type"]
          started_at?: string
          status?: string
        }
        Update: {
          completed_at?: string | null
          duration_seconds?: number | null
          error_message?: string | null
          id?: string
          parent_run_id?: string | null
          records_created?: number | null
          records_fetched?: number | null
          records_updated?: number | null
          source_id?: string | null
          source_type?: Database["public"]["Enums"]["data_source_type"]
          started_at?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "scrape_runs_parent_run_id_fkey"
            columns: ["parent_run_id"]
            isOneToOne: false
            referencedRelation: "scrape_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrape_runs_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "data_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      sources: {
        Row: {
          content_hash: string | null
          data_source: string
          fetched_at: string
          id: string
          mime_type: string | null
          published_at: string | null
          publisher: string | null
          title: string | null
          url: string
        }
        Insert: {
          content_hash?: string | null
          data_source: string
          fetched_at?: string
          id?: string
          mime_type?: string | null
          published_at?: string | null
          publisher?: string | null
          title?: string | null
          url: string
        }
        Update: {
          content_hash?: string | null
          data_source?: string
          fetched_at?: string
          id?: string
          mime_type?: string | null
          published_at?: string | null
          publisher?: string | null
          title?: string | null
          url?: string
        }
        Relationships: []
      }
    }
    Views: {
      influence_registry_overview: {
        Row: {
          actors_total: number | null
          clients_total: number | null
          companies_total: number | null
          contacts_total: number | null
          filings_total: number | null
          money_rows_total: number | null
          recorded_amount_total: number | null
        }
        Relationships: []
      }
      politician_current_office_compensation: {
        Row: {
          amount: number | null
          annual_amount: number | null
          annual_amount_eur: number | null
          chamber_id: string | null
          country_code: string | null
          country_name: string | null
          created_at: string | null
          currency: string | null
          date_to: string | null
          effective_date: string | null
          id: string | null
          jurisdiction: string | null
          notes: string | null
          office_title: string | null
          office_type: string | null
          period: string | null
          politician_country_code: string | null
          politician_id: string | null
          politician_jurisdiction: string | null
          politician_name: string | null
          politician_role: string | null
          raw_data: Json | null
          role_patterns: string[] | null
          source_label: string | null
          source_type: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string | null
          year: number | null
        }
        Relationships: []
      }
      politician_data_observatory_overview: {
        Row: {
          birth_year: number | null
          country_code: string | null
          country_name: string | null
          enriched_at: string | null
          has_biography: boolean | null
          has_photo: boolean | null
          id: string | null
          jurisdiction: string | null
          name: string | null
          party_abbreviation: string | null
          party_name: string | null
          role: string | null
          twitter_handle: string | null
          wikipedia_url: string | null
        }
        Insert: {
          birth_year?: number | null
          country_code?: string | null
          country_name?: string | null
          enriched_at?: string | null
          has_biography?: never
          has_photo?: never
          id?: string | null
          jurisdiction?: string | null
          name?: string | null
          party_abbreviation?: string | null
          party_name?: string | null
          role?: string | null
          twitter_handle?: string | null
          wikipedia_url?: string | null
        }
        Update: {
          birth_year?: number | null
          country_code?: string | null
          country_name?: string | null
          enriched_at?: string | null
          has_biography?: never
          has_photo?: never
          id?: string | null
          jurisdiction?: string | null
          name?: string | null
          party_abbreviation?: string | null
          party_name?: string | null
          role?: string | null
          twitter_handle?: string | null
          wikipedia_url?: string | null
        }
        Relationships: []
      }
      public_affiliations_visible: {
        Row: {
          affiliation_actor_id: string | null
          affiliation_entity_id: string | null
          affiliation_label: string | null
          affiliation_type: string | null
          claim_text: string | null
          confidence: number | null
          content_hash: string | null
          created_at: string | null
          data_source: string | null
          fetched_at: string | null
          id: string | null
          raw_data: Json | null
          review_status: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          source_title: string | null
          source_url: string | null
          subject_actor_id: string | null
          subject_politician_id: string | null
          trust_level: number | null
          updated_at: string | null
          visible: boolean | null
        }
        Insert: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label?: string | null
          affiliation_type?: string | null
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string | null
          created_at?: string | null
          data_source?: string | null
          fetched_at?: string | null
          id?: string | null
          raw_data?: Json | null
          review_status?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url?: string | null
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string | null
          visible?: boolean | null
        }
        Update: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label?: string | null
          affiliation_type?: string | null
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string | null
          created_at?: string | null
          data_source?: string | null
          fetched_at?: string | null
          id?: string | null
          raw_data?: Json | null
          review_status?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url?: string | null
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string | null
          visible?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "public_affiliations_affiliation_actor_id_fkey"
            columns: ["affiliation_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_affiliation_entity_id_fkey"
            columns: ["affiliation_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_actor_id_fkey"
            columns: ["subject_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      public_current_office_compensation: {
        Row: {
          amount: number | null
          annual_amount: number | null
          annual_amount_eur: number | null
          chamber_id: string | null
          country_code: string | null
          country_name: string | null
          created_at: string | null
          currency: string | null
          date_to: string | null
          effective_date: string | null
          id: string | null
          jurisdiction: string | null
          notes: string | null
          office_title: string | null
          office_type: string | null
          period: string | null
          raw_data: Json | null
          role_patterns: string[] | null
          source_label: string | null
          source_type: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string | null
          year: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      get_political_event_stats: { Args: never; Returns: Json }
      get_proposal_stats: { Args: never; Returns: Json }
      increment_total_records: {
        Args: {
          p_delta: number
          p_source_type: Database["public"]["Enums"]["data_source_type"]
        }
        Returns: undefined
      }
    }
    Enums: {
      data_source_type:
        | "eu_parliament"
        | "un_digital_library"
        | "twitter"
        | "official_record"
        | "news"
        | "financial_filing"
        | "parliamentary_record"
        | "court_filing"
        | "lobby_register"
        | "wikipedia"
        | "parltrack"
        | "transparency_register"
        | "lobbyfacts"
        | "eurostat_cofog"
        | "eurostat_macro"
        | "integrity_watch"
        | "gdelt"
        | "archive_twitter"
        | "llm_extraction"
        | "opencorporates"
        | "transparency_international"
        | "parlamento_pt"
        | "congreso_es"
        | "oireachtas"
        | "sejm"
        | "riksdag"
        | "tweedekamer"
        | "assemblee_nationale"
        | "bundestag_dip"
        | "folketinget"
        | "riigikogu"
        | "parlament_at"
        | "eduskunta"
        | "dz_rs"
        | "parliament_bg"
        | "chd_lu"
        | "lachambre_be"
        | "psp_cz"
        | "senato_ddl"
        | "saeima_lv"
        | "senat_ro"
        | "sabor_hr"
        | "eseimas_lt"
        | "hellenic_parliament"
        | "nrsr_sk"
        | "camera_atti"
        | "cyprus_budget_archive"
        | "hungary_budget_archive"
        | "malta_budget_archive"
        | "us_lda"
        | "us_fara"
        | "eu_transparency_register"
        | "opensanctions"
        | "wikidata_affiliation"
        | "curated_influence_media"
        | "tier1_news"
        | "wikidata_roster"
      political_event_type:
        | "vote"
        | "speech"
        | "committee_join"
        | "committee_leave"
        | "election"
        | "appointment"
        | "resignation"
        | "scandal"
        | "policy_change"
        | "party_switch"
        | "legislation_sponsored"
        | "foreign_meeting"
        | "lobbying_meeting"
        | "corporate_event"
        | "financial_disclosure"
        | "social_media"
        | "travel"
        | "donation_received"
        | "public_statement"
        | "court_case"
        | "media_appearance"
      sentiment_type: "positive" | "negative" | "neutral"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      data_source_type: [
        "eu_parliament",
        "un_digital_library",
        "twitter",
        "official_record",
        "news",
        "financial_filing",
        "parliamentary_record",
        "court_filing",
        "lobby_register",
        "wikipedia",
        "parltrack",
        "transparency_register",
        "lobbyfacts",
        "eurostat_cofog",
        "eurostat_macro",
        "integrity_watch",
        "gdelt",
        "archive_twitter",
        "llm_extraction",
        "opencorporates",
        "transparency_international",
        "parlamento_pt",
        "congreso_es",
        "oireachtas",
        "sejm",
        "riksdag",
        "tweedekamer",
        "assemblee_nationale",
        "bundestag_dip",
        "folketinget",
        "riigikogu",
        "parlament_at",
        "eduskunta",
        "dz_rs",
        "parliament_bg",
        "chd_lu",
        "lachambre_be",
        "psp_cz",
        "senato_ddl",
        "saeima_lv",
        "senat_ro",
        "sabor_hr",
        "eseimas_lt",
        "hellenic_parliament",
        "nrsr_sk",
        "camera_atti",
        "cyprus_budget_archive",
        "hungary_budget_archive",
        "malta_budget_archive",
        "us_lda",
        "us_fara",
        "eu_transparency_register",
        "opensanctions",
        "wikidata_affiliation",
        "curated_influence_media",
        "tier1_news",
        "wikidata_roster",
      ],
      political_event_type: [
        "vote",
        "speech",
        "committee_join",
        "committee_leave",
        "election",
        "appointment",
        "resignation",
        "scandal",
        "policy_change",
        "party_switch",
        "legislation_sponsored",
        "foreign_meeting",
        "lobbying_meeting",
        "corporate_event",
        "financial_disclosure",
        "social_media",
        "travel",
        "donation_received",
        "public_statement",
        "court_case",
        "media_appearance",
      ],
      sentiment_type: ["positive", "negative", "neutral"],
    },
  },
} as const
