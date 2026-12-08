insert into public.products (name,slug,description,price,category,stock_quantity,active,sort_order)
select 'Ziegenfleisch','ziegenfleisch','Ziegenfleisch aus dem Hinterländer Hof. Einmalige Lieferung, Preis pro Kilogramm.',20.00,'Lebensmittel',0,true,10
where not exists (select 1 from public.products where slug='ziegenfleisch');