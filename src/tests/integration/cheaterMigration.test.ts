import { strict as assert } from 'assert';
import { DataTypes, QueryTypes, Sequelize } from 'sequelize';
import { migrateCheaters } from '@/scripts/migrate_cheaters';

describe('migrateCheaters', () => {
  let sequelize: Sequelize;
  beforeEach(() => { sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false }); });
  afterEach(() => sequelize.close());

  it('adds the Steam column to an existing table, keeping its rows', async () => {
    const queryInterface = sequelize.getQueryInterface();
    await queryInterface.createTable('Cheaters', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      player_name: { type: DataTypes.STRING, allowNull: false },
    });
    await queryInterface.bulkInsert('Cheaters', [{ player_name: 'Foo#1234' }]);

    await migrateCheaters(queryInterface);
    await migrateCheaters(queryInterface);

    const rows = await sequelize.query('SELECT * FROM Cheaters', { type: QueryTypes.SELECT });
    assert.deepEqual(rows, [{ id: 1, player_name: 'Foo#1234', steam_id: null }]);
  });

  it('does nothing before the table exists', async () => {
    await migrateCheaters(sequelize.getQueryInterface());
  });
});
